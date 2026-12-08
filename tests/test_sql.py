"""`to_sql` against SQLite: never loses a row the query keeps, and keeps only those when exact.

The rows are generated, written to an in-memory table through the spec's column maps
(`conformance.schemas.columns`), and asked twice: by the WHERE clause and by the query's own
filter. Values come from a small pool so the queries name what the rows carry: random text
almost never matches, and a clause that matches nothing passes for any SQL at all.
"""

from __future__ import annotations

import math
import random
import sqlite3
from collections.abc import Sequence
from typing import Any

import pytest
from hypothesis import HealthCheck, example, given, settings
from hypothesis import strategies as st

from catalog import BUCKETS, KINDS, SCHEMA, STATES, Work
from conformance.corpus import random_source
from conformance.schemas import Line, SchemaName, columns, schema, sql_row
from test_props import _SOURCE  # pyright: ignore[reportPrivateUsage] — the shared generator
from test_units import Job
from textual_catsearch import TextField, parse, quote
from textual_catsearch.sql import Where, sql_fold, to_sql

_SETTINGS = settings(max_examples=600, deadline=None, suppress_health_check=[HealthCheck.too_slow])

# Words the rows carry and the queries ask for, with what LIKE and folding make awkward.
_WORDS = (
    "tv", "movie", "game", "film", "TV", "Café", "cafe", "CAFE", "50%", "50", "a_b", "ab",
    "back\\slash", "x'y", "", "watched", "want", "GET", "post", "del", "delete", "Straße",
    "strasse", "İstanbul", "istanbul", "o", "%", "_",
    "\u200b", "\u0301",  # fold to nothing: a needle that is a substring of anything
)  # fmt: skip
_WORD = st.sampled_from(_WORDS)
_NUMBER = st.one_of(
    st.integers(-3, 12),
    st.sampled_from((2**53 + 1, 2**62, -(2**63), 2**63 - 1)),
    st.floats(-20, 8000, allow_nan=False),
    st.sampled_from((300.0, 300.5, 0.0, -0.0, math.inf, -math.inf)),
)


# --- rows --------------------------------------------------------------------------------------
_WORKS = st.builds(
    Work,
    title=_WORD,
    kind=st.sampled_from((*KINDS, "", "TV", "Film", "café")),
    season=st.none() | st.integers(-2, 12) | st.sampled_from((2**62, -(2**63))),
    state=st.sampled_from((*STATES, "", "WATCHED")),
    bucket=st.sampled_from((*BUCKETS, "")),
    freshness=st.sampled_from(("fresh", "aging", "stale", "")),
    early_access=st.booleans(),
    genres=st.lists(_WORD, max_size=2).map(tuple),
)
_JOBS = st.builds(
    Job,
    name=_WORD,
    took=st.floats(-1, 8000, allow_nan=False)
    | st.sampled_from((300.0, 300.5, 0.0, math.inf, math.nan)),
    year=st.integers(1990, 2030) | st.sampled_from((2**62, -(2**63))),
)
_LINES = st.builds(
    Line,
    text=_WORD,
    fields=st.dictionaries(
        st.sampled_from(("method", "status")), st.sampled_from(("GET", "post", "del", "", "500"))
    ),
    level=st.integers(-1, 9),
)
_ROWS: dict[SchemaName, st.SearchStrategy[Any]] = {
    "catalog": _WORKS,
    "units": _JOBS,
    "dynamic": _LINES,
}


_EXAMPLE: dict[SchemaName, Any] = {
    "catalog": Work(),
    "units": Job("x", 0.0),
    "dynamic": Line("x", {}),
}


def _table(name: SchemaName, rows: Sequence[Any]) -> sqlite3.Connection:
    conn = sqlite3.connect(":memory:")
    conn.create_function("catsearch_fold", 1, sql_fold, deterministic=True)
    keys = list(sql_row(name, _EXAMPLE[name]))
    conn.execute(f"CREATE TABLE t (id INTEGER PRIMARY KEY, {', '.join(keys)})")
    marks = ", ".join("?" * (len(keys) + 1))
    insert = f"INSERT INTO t VALUES ({marks})"  # noqa: S608 — placeholders only
    conn.executemany(insert, [(i, *sql_row(name, r).values()) for i, r in enumerate(rows)])
    return conn


def _kept(conn: sqlite3.Connection, where: Where) -> set[int]:
    select = f"SELECT id FROM t WHERE {where.sql}"  # noqa: S608 — the clause under test
    return {i for (i,) in conn.execute(select, where.params)}


# --- queries -----------------------------------------------------------------------------------
@st.composite
def _clauses(draw: st.DrawFn, name: SchemaName) -> str:
    """Clauses over the mapped fields (and one that is not), with the rows' own words."""
    keys = [*columns(name), *(("genre", "platform") if name == "catalog" else ("re",))]
    parts: list[str] = []
    for _ in range(draw(st.integers(1, 4))):
        key = draw(st.sampled_from(keys))
        if key == "is":
            values = draw(
                st.lists(
                    st.sampled_from(
                        (*BUCKETS, "fresh", "stale", "early-access", "blocked", "nope")
                    ),
                    min_size=1,
                    max_size=2,
                )
            )
        elif key in ("season", "took", "year", "level"):
            values = [
                draw(st.sampled_from(("", ">", ">=", "<", "<="))) + str(draw(_NUMBER))
                for _ in range(draw(st.integers(1, 2)))
            ]
            values += draw(st.sampled_from(([], ["1..5"], ["5m..1h"], ["soon"])))
        else:
            values = draw(st.lists(_WORD, min_size=1, max_size=2))
        values += draw(st.sampled_from(([], [], ["none"])))
        sign = draw(st.sampled_from(("", "", "-")))
        joiner = draw(st.sampled_from((",", "+")))
        parts.append(f"{sign}{key}:" + joiner.join(quote(v) if v != "none" else v for v in values))
    glue = draw(st.sampled_from((" ", " OR ")))
    text = glue.join(parts)
    return draw(st.sampled_from((text, f"-({text})", f"({text}) OR {parts[0]}")))


@st.composite
def _case(draw: st.DrawFn) -> tuple[SchemaName, str, list[Any]]:
    name: SchemaName = draw(st.sampled_from(("catalog", "units", "dynamic")))
    walked = random_source(random.Random(draw(st.integers(0, 2**32))), name)
    others = (_SOURCE,) if name == "catalog" else ()
    source = draw(st.one_of(_clauses(name), _clauses(name), st.just(walked), *others))
    return name, source, draw(st.lists(_ROWS[name], max_size=8))


# --- the guarantee -----------------------------------------------------------------------------
@_SETTINGS
@given(_case())
# A value that folds to nothing is in every text, but `''` is no text at all.
@example(("units", 'name:"\u200b"', [Job("", 0.0), Job("x", 0.0)]))
@example(("catalog", 'kind:"\u0301"', [Work(kind="")]))
@example(("dynamic", "-method:none", [Line("x", {"method": ""}), Line("y", {})]))
# NaN is no number, as SQLite stores it (NULL).
@example(("units", "took:none", [Job("nan", math.nan), Job("x", 1.0)]))
@example(("units", "-took:none", [Job("nan", math.nan), Job("x", 1.0)]))
def test_the_sql_never_loses_a_row_and_keeps_only_them_when_exact(
    case: tuple[SchemaName, str, list[Any]],
) -> None:
    name, source, rows = case
    s = schema(name)
    query = parse(source, s)
    where = to_sql(query.expr, s, columns(name))
    kept = {i for i, row in enumerate(rows) if query.matches(row)}
    with _table(name, rows) as conn:
        found = _kept(conn, where)
    assert kept <= found, (source, where)
    if where.exact:
        assert kept == found, (source, where)


@pytest.mark.parametrize(
    ("name", "source"),
    [
        ("catalog", "kind:film season:2..5 -state:watched"),
        ("catalog", "(kind:tv OR season:none) is:fresh,available"),
        ("catalog", "state:want+watched -(kind:game OR is:early-access)"),
        ("units", 'name:"50%" took:>5m year:..2024'),
        ("units", "name:a_b,cafe -took:none"),
        ("dynamic", "method:del,post level:>3 -text:idle"),
    ],
)
def test_what_the_map_covers_is_exact(name: SchemaName, source: str) -> None:
    where = to_sql(parse(source, schema(name)).expr, schema(name), columns(name))
    assert where.exact
    assert "TRUE" not in where.sql


@pytest.mark.parametrize(
    "source",
    [
        "genre:horror",  # several values: no column
        "platform:netflix",  # custom: code
        "sequel-of.kind:tv",  # a relation path
        "is:blocked",  # a flag left to the evaluator
        "-genre:horror",  # the complement of a superset is no superset
        "kind:tv OR genre:horror",
    ],
)
def test_what_it_does_not_cover_keeps_every_row(source: str) -> None:
    where = to_sql(parse(source, SCHEMA).expr, SCHEMA, columns("catalog"))
    assert (where.sql, where.params, where.exact) == ("TRUE", (), False)


def test_the_part_it_can_ask_still_narrows() -> None:
    where = to_sql(parse("kind:tv genre:horror", SCHEMA).expr, SCHEMA, columns("catalog"))
    assert where.params == ("tv",) and not where.exact


# --- values stay out of the text ---------------------------------------------------------------
@settings(max_examples=300, deadline=None)
@given(st.text(max_size=20), st.sampled_from(("name", "took", "year")))
def test_a_value_is_only_ever_bound(value: str, key: str) -> None:
    """Whatever is typed, the SQL text is the text for any other value of its shape."""
    from test_units import SCHEMA as UNITS

    typed = to_sql(parse(f"{key}:{quote(value)}", UNITS).expr, UNITS, columns("units"))
    plain = to_sql(parse(f"{key}:x", UNITS).expr, UNITS, columns("units"))
    if typed.params and plain.params and len(typed.params) == len(plain.params):
        assert typed.sql == plain.sql


def test_like_wildcards_and_the_escape_are_escaped() -> None:
    from test_units import SCHEMA as UNITS

    where = to_sql(parse(r'name:"50%_\x"', UNITS).expr, UNITS, columns("units"))
    assert where.params == (r"%50\%\_\\x%",)
    assert "ESCAPE '\\'" in where.sql


def test_numbered_placeholders_count_from_first() -> None:
    where = to_sql(
        parse("kind:tv,film season:1..3", SCHEMA).expr,
        SCHEMA,
        columns("catalog"),
        placeholder="$",
        first=4,
    )
    assert all(f"${i}" in where.sql for i in range(4, 8)) and "$8" not in where.sql
    assert "?" not in where.sql


def test_a_bound_past_64_bits_binds_as_a_float() -> None:
    big = "9" * 30
    where = to_sql(parse(f"season:{big}", SCHEMA).expr, SCHEMA, columns("catalog"))
    assert where.params == (float(big), float(big))
    huge = to_sql(parse("season:" + "9" * 400, SCHEMA).expr, SCHEMA, columns("catalog"))
    assert huge.params == (math.inf, math.inf)
    with _table("catalog", [Work(season=2**62)]) as conn:
        assert _kept(conn, huge) == set()


# --- a map that cannot be meant ------------------------------------------------------------
@pytest.mark.parametrize(
    ("columns_", "why"),
    [
        ({"nope": "x"}, '"nope" is no field of the schema'),
        ({"title": "t"}, '"title" is an alias of "name": map the field by its name'),
        ({"platform": "p"}, '"platform" is a custom field'),
        ({"is": "flags"}, '"is" is a flag field: map each flag to its SQL'),
        ({"is": {"fresh": "f"}}, 'flag field "is" has no SQL for available'),
        (
            {"is": {**dict.fromkeys(columns("catalog")["is"]), "nope": "x"}},
            'flag field "is" has no flag nope',
        ),  # pyright: ignore[reportArgumentType]
        ({"kind": {"tv": "x"}}, '"kind" holds values, not flags'),
        ({"kind": "  "}, '"kind" is mapped to no SQL'),
    ],
)
def test_a_map_that_cannot_be_meant_is_refused(columns_: Any, why: str) -> None:
    with pytest.raises(ValueError, match=why.replace("(", r"\(")):
        to_sql(parse("kind:tv", SCHEMA).expr, SCHEMA, columns_)


def test_a_fold_name_and_a_first_placeholder_are_checked() -> None:
    expr = parse("kind:tv", SCHEMA).expr
    with pytest.raises(ValueError, match="not a plain SQL name"):
        to_sql(expr, SCHEMA, {}, fold="fold; DROP TABLE t")
    with pytest.raises(ValueError, match="count from 1"):
        to_sql(expr, SCHEMA, {}, placeholder="$", first=0)


def test_a_flag_left_to_the_evaluator_is_said_with_none() -> None:
    flags = {f: None for f in columns("catalog")["is"]}  # pyright: ignore[reportUnknownVariableType]
    where = to_sql(parse("is:fresh", SCHEMA).expr, SCHEMA, {"is": flags})  # pyright: ignore[reportUnknownArgumentType]
    assert not where.exact


def test_sql_fold_folds_text_and_keeps_null() -> None:
    assert sql_fold(None) is None
    assert sql_fold("Café") == "cafe"
    assert sql_fold(7) == "7"
    assert isinstance(SCHEMA.field("name"), TextField)
