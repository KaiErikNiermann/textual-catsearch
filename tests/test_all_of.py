"""All-of lists: ``tag:a+b`` needs every value, where ``tag:a,b`` needs one.

Each case states the rows it keeps, so the meaning is read off the test rather than inferred
from an implementation. The rule under all of them: ``key:a+b`` answers as ``(key:a) (key:b)``.
"""

from __future__ import annotations

import os

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from catalog import SCHEMA, Work, keep
from textual_catsearch import (
    CustomField,
    Fault,
    Or,
    Schema,
    Term,
    TextField,
    VocabEntry,
    Vocabulary,
    parse,
    pinned,
    render,
    suggest,
    with_term,
    without,
)
from textual_catsearch.widgets.completing import _typed_value  # pyright: ignore[reportPrivateUsage]

BOTH = Work(title="Both", genres=("horror", "thriller"), years=(2024, 2025))
HORROR = Work(title="Horror", genres=("horror",), years=(2024,))
THRILLER = Work(title="Thriller", genres=("thriller",), years=(2025,))
NEITHER = Work(title="Neither", genres=("drama",))
BARE = Work(title="Bare")
ROWS = (BOTH, HORROR, THRILLER, NEITHER, BARE)


@pytest.mark.parametrize(
    ("source", "kept"),
    [
        ("genre:horror+thriller", ["Both"]),
        ("genre:horror,thriller", ["Both", "Horror", "Thriller"]),
        ("-genre:horror+thriller", ["Horror", "Thriller", "Neither", "Bare"]),
        ("genre:horror+horror", ["Both", "Horror"]),
        ("genre:hor+thrill", ["Both"]),  # each value matches as it would alone: a substring
        ("year:2024+2025", ["Both"]),
        ("year:2024+>2024", ["Both"]),
        ("year:2024+soon", []),  # a value that is no number can never hold
        ("genre:none+horror", []),
        ("genre:horror tag:thriller", ["Both"]),  # different keys AND, as ever
        ("genre:drama genre:horror+thriller", ["Both", "Neither"]),  # a repeated key ORs
        ("(genre:horror) (genre:thriller)", ["Both"]),  # what `+` spells in one clause
    ],
)
def test_an_all_of_list_keeps_rows_with_every_value(source: str, kept: list[str]) -> None:
    assert keep(source, *ROWS) == kept


def test_all_of_is_the_conjunction_of_its_values_on_every_field_kind() -> None:
    flags = parse("is:watched+early-access", SCHEMA)
    assert flags.terms == (Term("is", ("watched", "early-access"), every=True),)
    row = Work(title="Early", bucket="watched", early_access=True)
    assert keep("is:watched+early-access", row, Work(bucket="watched")) == ["Early"]


@pytest.mark.parametrize(
    ("source", "written"),
    [
        ("genre:horror+thriller", "genre:horror+thriller"),
        ("genre:horror+", "genre:horror"),  # one condition is not a list
        ("genre:+horror+", "genre:horror"),
        ("genre:none+horror", "genre:none+horror"),
        ('genre:"a+b"', 'genre:"a+b"'),  # quoted, `+` is a character
        ('genre:"a"+"b c"', 'genre:a+"b c"'),
        ("genre:a genre:b+c", "genre:a OR genre:b+c"),
        ("genre:a+b genre:c+d", "genre:a+b OR genre:c+d"),
    ],
)
def test_render_writes_an_all_of_list_back_with_plus(source: str, written: str) -> None:
    query = parse(source, SCHEMA)
    assert render(query.expr, SCHEMA) == written
    assert parse(written, SCHEMA).expr == query.expr


def test_a_single_condition_is_never_all_of() -> None:
    """One spelling per clause: `genre:a+` is `genre:a`, so render and parse agree."""
    assert parse("genre:horror+", SCHEMA).terms == (Term("genre", ("horror",)),)


def test_repeated_keys_with_an_all_of_clause_read_as_alternatives() -> None:
    expr = parse("genre:a genre:b+c genre:d", SCHEMA).expr
    assert expr.parts == (  # type: ignore[union-attr]
        Or((Term("genre", ("a", "d")), Term("genre", ("b", "c"), every=True))),
    )


def test_mixing_comma_and_plus_is_reported_and_read_as_the_comma_list() -> None:
    query = parse("genre:a,b+c", SCHEMA)
    assert query.terms == (Term("genre", ("a", "b+c")),)
    assert [d.fault for d in query.diagnostics] == [Fault.MIXED_LIST]
    assert "group them" in query.notice


def test_none_with_plus_is_reported() -> None:
    query = parse("genre:none+horror", SCHEMA)
    assert [d.fault for d in query.diagnostics] == [Fault.NONE_AND_VALUE]


def test_a_field_that_spells_values_with_plus_keeps_it_as_a_character() -> None:
    """A regex field declares `+` as its own, so `a+` there is one value, never a list."""

    def text(row: str) -> str:
        return row

    def contains(row: str, value: str) -> bool:
        return value in row

    regex: Schema[str] = Schema(
        [TextField("text", text), CustomField("re", contains, unquoted="+")], bare="text"
    )
    query = parse("re:a+b", regex)
    assert query.terms == (Term("re", ("a+b",)),)
    assert query.diagnostics == ()
    assert render(query.expr, regex) == "re:a+b"


def test_pinning_keeps_what_rides_along_as_a_condition() -> None:
    query = parse("is:watched+early-access kind:tv", SCHEMA)
    among = ("available", "watched")
    assert pinned(query, "is", among) == "watched"
    assert (
        with_term(query, Term("is", ("available",)), among=among)
        == "is:available+early-access kind:tv"
    )
    assert without(query, "is", among=among) == "is:early-access kind:tv"


def test_completion_after_plus_offers_the_next_value_less_the_listed_ones() -> None:
    vocab = Vocabulary({"genre": (VocabEntry("horror", 3), VocabEntry("thriller", 2))})
    source = "genre:horror+"
    picks = suggest(source, len(source), SCHEMA, vocab)
    assert [(p.label, p.insert) for p in picks] == [("thriller", "genre:horror+thriller")]
    source = "genre:horror+th"
    assert [p.insert for p in suggest(source, len(source), SCHEMA, vocab)] == [
        "genre:horror+thriller"
    ]


@pytest.mark.parametrize(
    ("token", "typed"),
    [("genre:horror+", ""), ("genre:horror+th", "th"), ("genre:a,b", "b")],
)
def test_the_bar_previews_nothing_after_a_trailing_plus(token: str, typed: str) -> None:
    assert _typed_value(token) == typed


def test_plus_is_the_character_the_reserve_was_kept_for() -> None:
    """`person:A24+Neon` was reported as reserved punctuation, so no saved query relied on it."""
    query = parse("person:A24+Neon", SCHEMA)
    assert query.terms == (Term("person", ("A24", "Neon"), every=True),)
    assert query.diagnostics == ()


# --- every spelling of a list is the same list ---------------------------------------------
_VALUES = ("drama", '"drama"', '"sci fi"', '"a,b"', '"a+b"')
_SPACING = (("", ""), ("", " "), (" ", ""), (" ", " "), ("", "  "))


@pytest.mark.parametrize("sep", [",", "+"])
@pytest.mark.parametrize("first", _VALUES)
@pytest.mark.parametrize("second", ('"x"', "x", '"y z"'))
@pytest.mark.parametrize(("before", "after"), _SPACING)
def test_spaces_beside_a_separator_never_split_the_list(
    sep: str, first: str, second: str, before: str, after: str
) -> None:
    """`genre:a + b`, `genre:a ,b`, `genre:"a"+ "b"`: all the list `genre:a<sep>b`."""
    compact = f"genre:{first}{sep}{second}"
    spaced = f"genre:{first}{before}{sep}{after}{second}"
    assert parse(spaced, SCHEMA) == parse(compact, SCHEMA)
    assert len(parse(spaced, SCHEMA).terms) == 1
    assert parse(spaced, SCHEMA).diagnostics == ()


@pytest.mark.parametrize(
    "source",
    ["genre:a + -genre:b", "genre:a + (genre:b)", "genre:a + OR genre:b", "genre:a + kind:tv"],
)
def test_a_separator_does_not_swallow_a_clause_of_its_own(source: str) -> None:
    """What starts a clause (a sign, a bracket, OR, a key) is never the next value: the stray
    separator falls away and the clause stays its own, as with no separator at all."""
    assert parse(source, SCHEMA).expr == parse(source.replace(" + ", " "), SCHEMA).expr


# --- completion for every member of a list -------------------------------------------------
_VOCAB = Vocabulary(
    {"genre": (VocabEntry("horror", 3), VocabEntry("thriller", 2), VocabEntry("drama", 1))}
)


@pytest.mark.parametrize(
    ("source", "caret", "inserts"),
    [
        # the first member, the list's other value left out and kept as written
        ("genre:hor+thriller", 9, ["genre:horror+thriller"]),
        ("genre:hor,thriller", 9, ["genre:horror,thriller"]),
        ("genre:hor + thriller", 9, ["genre:horror + thriller"]),
        ('genre:"hor"+"thriller"', 10, ['genre:horror+"thriller"']),
        # a middle member
        ("genre:horror+th+drama", 15, ["genre:horror+thriller+drama"]),
        ("genre:horror , th , drama", 17, ["genre:horror , thriller , drama"]),
        # the last member
        ("genre:horror+thr", 16, ["genre:horror+thriller"]),
        ("genre:horror + thr", 18, ["genre:horror + thriller"]),
        ('genre:horror+"thr', 17, ["genre:horror+thriller"]),
        # an empty member offers every value but the listed ones
        ("genre:horror+", 13, ["genre:horror+thriller", "genre:horror+drama"]),
        ("genre:horror + ", 15, ["genre:horror + thriller", "genre:horror + drama"]),
    ],
)
def test_every_member_of_a_list_completes_against_its_field(
    source: str, caret: int, inserts: list[str]
) -> None:
    assert [p.insert for p in suggest(source, caret, SCHEMA, _VOCAB)] == inserts


# --- an odd spelling is read as meant, or said; never quietly something else ----------------
@pytest.mark.parametrize(
    ("source", "reading", "faults"),
    [
        # read as written, with nothing to say: the language's own spellings
        ('genre:"a""b"', 'genre:"a""b"', set[str]()),  # "" inside quotes is a quote
        ('genre:"a" "b"', "genre:a b", set[str]()),  # a space between values ends the clause
        ("genre:a,b c", "genre:a,b c", set[str]()),
        ('genre:"none"+a', 'genre:"none"+a', set[str]()),  # quoted, none is a value
        # an empty item: left out, and said
        ("genre:a,", "genre:a", {"empty-item"}),
        ("genre:a+", "genre:a", {"empty-item"}),
        ("genre:,a", "genre:a", {"empty-item"}),
        ("genre:+a", "genre:a", {"empty-item"}),
        ("genre:a,,b", "genre:a,b", {"empty-item"}),
        ("genre:a++b", "genre:a+b", {"empty-item"}),
        ('genre:a,""', "genre:a", {"empty-item"}),
        ('genre:a," "', "genre:a", {"empty-item"}),
        ("genre:a , , b", "genre:a,b", {"empty-item"}),
        ("genre:a + + b", "genre:a+b", {"empty-item"}),
        ("genre:a ++ b", "genre:a+b", {"empty-item"}),
        ("genre:a, kind:tv", "genre:a kind:tv", {"empty-item"}),
        ("genre:a + -b", "genre:a -b", {"empty-item"}),
        ("(genre:a,)", "(genre:a)", {"empty-item"}),
        ("year:2020+", "year:2020", {"empty-item"}),
        ("genre:none,", "genre:none", {"empty-item"}),
        # nothing at all: the clause constrains nothing, and says so
        ("genre:,", "", {"empty-value"}),
        ("genre:+", "", {"empty-value"}),
        ('genre:""', "", {"empty-value"}),
        ("genre: a", "a", {"empty-value"}),
        # quotes inside a value: read as one value, and said
        ('genre:"a"b', "genre:ab", {"partly-quoted"}),
        ('genre:a"b"c', "genre:abc", {"partly-quoted"}),
        ('genre:a""b', "genre:ab", {"partly-quoted"}),
        # both kinds of list in one: read as the , list, and said
        ("genre:a+,b", 'genre:"a+",b', {"mixed-list"}),
        ("genre:a,b+c", 'genre:a,"b+c"', {"mixed-list"}),
        ("genre:a+b,", 'genre:"a+b"', {"mixed-list", "empty-item"}),
        # the rest of the grammar's slips, as before
        ('genre:"a,b', 'genre:"a,b"', {"unclosed-quote"}),
        ("genre:a|b", 'genre:"a|b"', {"reserved"}),
        ("genre:a OR", "genre:a", {"dangling-or"}),
        ("genre:none+a", "genre:none+a", {"none-and-value"}),
        ("year:2020+soon", "year:2020+soon", {"not-a-number"}),
    ],
)
def test_an_odd_spelling_is_read_as_meant_or_said(
    source: str, reading: str, faults: set[str]
) -> None:
    query = parse(source, SCHEMA)
    assert render(query.expr, SCHEMA) == reading
    assert {d.fault.value for d in query.diagnostics} == faults


# Items and separators chosen to be awkward: empty, a space, empty quotes, quoted separators, a
# value quoted in part; doubled, spaced, leading and trailing separators, and both kinds at once.
_ITEMS = ("a", '"b"', '"c d"', "", " ", '""', '" "', '"e,f"', '"g+h"', 'x"y"z')
_JOINS = (",", "+", ", ", " + ", " ,", "+ ", ",,", "++", ", ,", "+ +")


def _cut(raw: str, seps: str) -> list[str]:
    """`raw` cut at the characters of `seps` outside quotes: the model's own splitter."""
    items: list[str] = []
    current, quoted = "", False
    for ch in raw:
        if ch == '"':
            quoted = not quoted
        if ch in seps and not quoted:
            items.append(current)
            current = ""
        else:
            current += ch
    return [*items, current]


def _whole(item: str) -> bool:
    """Is the item one quoted value, quotes at both ends and nowhere else?"""
    return item.startswith('"') and item.endswith('"') and item.count('"') == 2


def _expected(raw: str) -> tuple[set[str], list[str], bool]:
    """What the list must report, and, when nothing, the values it means and whether all-of.

    Independent of the parser: it knows only this test's alphabet, where every quote opens or
    closes a value and no value is `none`.
    """
    unquoted = "".join(part for i, part in enumerate(raw.split('"')) if i % 2 == 0)
    comma, plus = "," in unquoted, "+" in unquoted
    items = [item.strip() for item in _cut(raw, "," if comma else "+")]
    bare = [item.replace('"', "").strip() for item in items]
    faults: set[str] = set()
    if comma and plus:
        faults.add("mixed-list")
    if not any(bare):
        faults.add("empty-value")
    elif not all(bare):
        faults.add("empty-item")
    if any(
        '"' in item and value and not _whole(item) for item, value in zip(items, bare, strict=True)
    ):
        faults.add("partly-quoted")
    return faults, [v for v in bare if v], plus and not comma


# Cheap per example, and the space is wide (10 items, 10 joins, ends): far more than the default.
_SPELLINGS = int(os.environ.get("CATSEARCH_SPELLING_EXAMPLES", "2000"))


@settings(max_examples=_SPELLINGS, deadline=None)
@given(
    st.lists(st.sampled_from(_ITEMS), min_size=1, max_size=4),
    st.lists(st.sampled_from(_JOINS), min_size=3, max_size=3),
    st.sampled_from(("", ",", "+", ", ")),
    st.sampled_from(("", ",", "+", " ,", " +")),
)
def test_no_spelling_of_a_list_changes_it_silently(
    items: list[str], joins: list[str], lead: str, tail: str
) -> None:
    """Every list either means what its items say, or reports why it does not."""
    raw = lead + "".join(item + joins[i % len(joins)] for i, item in enumerate(items[:-1]))
    raw += items[-1] + tail
    faults, values, every = _expected(raw)
    query = parse(f"genre:{raw}", SCHEMA)
    found = {d.fault.value for d in query.diagnostics}
    assert faults <= found, f"genre:{raw!r} reported {found}, should report {faults}"
    if not faults:
        assert found == set()
        assert query.terms == (Term("genre", tuple(values), every=every and len(values) > 1),)
