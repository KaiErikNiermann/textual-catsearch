"""The schemas the shared spec is written against, over the rows in ``spec/rows``.

``js/test/harness/schemas.ts`` declares the same three, over the same JSON. They are kept
deliberately plain (every accessor reads a key; every test is a fold or an equality) so the two
declarations cannot disagree about anything but the library under test.

* ``catalog``: every field kind, aliases, a normaliser, relations (``tests/catalog.py``).
* ``units``: number fields with a unit parser (``tests/test_units.py``).
* ``dynamic``: undeclared keys, dotted keys, a ``check``, an ``every`` field, a relation.
"""

from __future__ import annotations

import json
from collections import Counter
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any, Literal, cast

from catalog import BUCKETS, Work
from catalog import SCHEMA as CATALOG
from test_units import SCHEMA as UNITS
from test_units import Job
from textual_catsearch import (
    CustomField,
    EnumField,
    NumberField,
    Relation,
    Schema,
    TextField,
    VocabEntry,
    Vocabulary,
)
from textual_catsearch.sql import Columns
from textual_catsearch.text import fold

__all__ = ["SPEC", "SchemaName", "columns", "made_rows", "rows", "schema", "sql_row", "vocabulary"]

SPEC = Path(__file__).resolve().parents[2] / "spec"

type SchemaName = Literal["catalog", "units", "dynamic"]


@dataclass(frozen=True, eq=False)
class Line:
    text: str
    fields: dict[str, str]
    level: int = 0
    parent: Line | None = None


def _kv(key: str) -> CustomField[Line]:
    def test(row: Line, value: str) -> bool:
        have = row.fields.get(key)
        return have is not None and fold(have) == fold(value)

    return CustomField(key, test, empty=lambda row: key not in row.fields, detail="a key")


def _dynamic(key: str) -> CustomField[Line] | None:
    return None if key == "nope" else _kv(key)


def _pair(row: Line, value: str) -> bool:
    key, sep, want = value.partition("=")
    return bool(sep) and row.fields.get(key) == want


METHODS = ("get", "post", "put", "delete")


def _method(value: str) -> str:
    """``del`` is short for ``delete``: a closed field's choices are checked after this."""
    return "delete" if fold(value) == "del" else value


def _balanced(value: str) -> str | None:
    return None if value.count("(") == value.count(")") else "unbalanced brackets"


DYNAMIC: Schema[Line] = Schema(
    [
        TextField("text", lambda r: r.text),
        NumberField("level", lambda r: r.level),
        CustomField("re", lambda r, v: fold(v) in fold(r.text), check=_balanced, unquoted="()|*+?"),
        CustomField("kv", _pair, every=True, unquoted="=/"),
        EnumField(
            "method",
            lambda r: r.fields.get("method"),
            choices=METHODS,
            normalize=_method,
            closed=True,
        ),
    ],
    bare="text",
    relations=[Relation("parent", lambda r: () if r.parent is None else (r.parent,))],
    dynamic=_dynamic,
)


def _work(data: dict[str, Any]) -> Work:
    return Work(
        title=data.get("title", "Reacher: Season 3"),
        aliases=tuple(data.get("aliases", ())),
        kind=data.get("kind", "tv"),
        years=tuple(data.get("years", ())),
        season=data.get("season"),
        genres=tuple(data.get("genres", ())),
        themes=tuple(data.get("themes", ())),
        cast=tuple(data.get("cast", ())),
        director=tuple(data.get("director", ())),
        state=data.get("state", "want"),
        bucket=data.get("bucket", "available"),
        freshness=data.get("freshness", "fresh"),
        blockers=tuple(data.get("blockers", ())),
        early_access=data.get("early_access", False),
        platforms=tuple((s, tuple(m)) for s, m in data.get("platforms", ())),
        sequel_of=tuple(_work(w) for w in data.get("sequel_of", ())),
        prequel_of=tuple(_work(w) for w in data.get("prequel_of", ())),
    )


def _job(data: dict[str, Any]) -> Job:
    return Job(name=data["name"], took=data["took"], year=data.get("year", 2020))


def _line(data: dict[str, Any]) -> Line:
    parent = data.get("parent")
    return Line(
        text=data["text"],
        fields=dict(data["fields"]),
        level=data.get("level", 0),
        parent=None if parent is None else _line(parent),
    )


def schema(name: SchemaName) -> Schema[Any]:
    match name:
        case "catalog":
            return CATALOG
        case "units":
            return UNITS
        case "dynamic":
            return DYNAMIC


@cache
def rows(name: SchemaName) -> tuple[Any, ...]:
    data: list[dict[str, Any]] = json.loads((SPEC / "rows" / f"{name}.json").read_text("utf-8"))
    return made_rows(name, data)


def made_rows(name: SchemaName, data: list[dict[str, Any]]) -> tuple[Any, ...]:
    """Rows of ``name``'s schema from their JSON, as ``spec/rows`` holds them."""
    match name:
        case "catalog":
            return tuple(_work(d) for d in data)
        case "units":
            return tuple(_job(d) for d in data)
        case "dynamic":
            return tuple(_line(d) for d in data)


@cache
def vocabulary(name: SchemaName) -> Vocabulary:
    """The rows' vocabulary; for ``dynamic``, with the data's keys counted per row."""
    found = schema(name).vocabulary(rows(name))
    if name != "dynamic":
        return found
    keys: Counter[str] = Counter()
    for row in rows(name):
        keys.update(list(row.fields))
    return Vocabulary(found.entries, keys=tuple(VocabEntry(k, n) for k, n in keys.items()))


# --- the rows as a table, for `to_sql` -------------------------------------------------------
_CATALOG_FLAGS: dict[str, str | None] = {
    **{b: f"bucket = '{b}'" for b in BUCKETS},
    "blocked": None,  # a list of blockers: not one column
    "dated": None,
    "tba": None,
    "fresh": "freshness = 'fresh'",
    "aging": "freshness = 'aging'",
    "stale": "freshness = 'stale'",
    "early-access": "early_access",
}


def columns(name: SchemaName) -> Columns:
    """Each spec schema's fields that live in one column, mapped to it (see ``sql_row``)."""
    match name:
        case "catalog":
            return {"kind": "kind", "season": "season", "state": "state", "is": _CATALOG_FLAGS}
        case "units":
            return {"name": "name", "took": "took", "year": "year"}
        case "dynamic":
            return {"text": "text", "level": "level", "method": "method"}


def sql_row(name: SchemaName, row: Any) -> dict[str, Any]:
    """A row as the columns ``columns`` names hold it: what each field's accessor returns."""
    match name:
        case "catalog":
            w = cast("Work", row)
            return {
                "kind": w.kind,
                "season": w.season,
                "state": w.state,
                "bucket": w.bucket,
                "freshness": w.freshness,
                "early_access": w.early_access,
            }
        case "units":
            j = cast("Job", row)
            return {"name": j.name, "took": j.took, "year": j.year}
        case "dynamic":
            line = cast("Line", row)
            return {"text": line.text, "level": line.level, "method": line.fields.get("method")}
