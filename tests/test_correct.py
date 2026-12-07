"""Corrections: what "did you mean" offers, and the laws every offer keeps.

The table states each offer in full. The properties hold for any query the grammar generator
makes: an offer's changes rebuild its text, never overlap, only ever make the faults they claim
to fix rarer, and only ever name keys and values the schema takes.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Iterable

import pytest
from hypothesis import assume, given, settings
from hypothesis import strategies as st

from catalog import SCHEMA, Work
from test_props import _SOURCE  # pyright: ignore[reportPrivateUsage] — the shared generator
from textual_catsearch import Fault, Field, Relation, VocabEntry, Vocabulary, fold, parse
from textual_catsearch.correct import (
    Change,
    applied,
    correct,
    distance,
    nearest,
)

VOCAB = Vocabulary(
    {
        "genre": (VocabEntry("horror", 5), VocabEntry("thriller", 3), VocabEntry("drama", 2)),
        "tag": (VocabEntry("horror", 5), VocabEntry("body horror", 1)),
        "cast": (VocabEntry("Zendaya", 2), VocabEntry("Alan Ritchson", 1)),
    }
)


@pytest.mark.parametrize(
    ("source", "text", "reasons"),
    [
        # a key near a field or an alias
        ("gnere:horror", "genre:horror", ["field"]),
        ("si:watched", "is:watched", ["field"]),
        ("actr:zendaya", "actor:zendaya", ["field"]),  # the alias that is nearest, as typed
        ("-gnere:horror", "-genre:horror", ["field"]),
        ("(gnere:horror OR kind:tv)", "(genre:horror OR kind:tv)", ["field"]),
        # a value that matches nothing on offer, near one that does
        ("genre:horor", "genre:horror", ["value"]),
        ("genre:horor+thriler", "genre:horror+thriller", ["value", "value"]),
        ("genre:horor, drama", "genre:horror, drama", ["value"]),
        ("kind:moive", "kind:movie", ["value"]),
        ("-is:watchd", "-is:watched", ["value"]),
        ('cast:"Zendya"', "cast:Zendaya", ["value"]),
        ("gnere:horor", "genre:horror", ["field", "value"]),
        # a segment of a relation path: relations before a `.`, a field at the end
        ("sequal-of.year:2020", "sequel-of.year:2020", ["field"]),
        ("sequel-of.yera:2020", "sequel-of.year:2020", ["field"]),
        ("sequal-of.yera:2020", "sequel-of.year:2020", ["field", "field"]),
        ("sequal-to.prequel-of.knd:tv", "sequel-to.prequel-of.kind:tv", ["field", "field"]),
        ("-sequal-of.genre:horror", "-sequel-of.genre:horror", ["field"]),
        ("prequl-of.gnere:horor", "prequel-of.genre:horror", ["field", "field", "value"]),
        # a slip the parser reported, fixed as it read it
        ("cast:O.Connor", 'cast:"O.Connor"', ["reserved"]),
        ("genre:a,,b", "genre:a,b", ["empty-item"]),
        ("genre:horror, kind:tv", "genre:horror kind:tv", ["empty-item"]),
        ('genre:a"b"c', "genre:abc", ["partly-quoted"]),
        ('kind:tv OR"dune"', 'kind:tv OR "dune"', ["partly-quoted"]),  # the space the OR lost
        ('kind:tv |"dune"', 'kind:tv | "dune"', ["partly-quoted"]),
        ('(dune OR"arrival")', '(dune OR "arrival")', ["partly-quoted"]),
        ("genre:none+horror", "genre:none,horror", ["none-and-value"]),
        ('cast:"Zen', 'cast:"Zen"', ["unclosed-quote"]),
        ("(kind:tv", "(kind:tv)", ["unclosed-group"]),
        ("((kind:tv", "((kind:tv))", ["unclosed-group"]),
        ("kind:tv)", "kind:tv", ["stray-close"]),
        ("kind:tv OR", "kind:tv", ["dangling-or"]),
    ],
)
def test_the_offer_for_a_slip(source: str, text: str, reasons: list[str]) -> None:
    found = correct(source, SCHEMA, VOCAB)
    assert found is not None
    assert found.text == text
    assert [str(c.reason) for c in found.changes] == reasons


@pytest.mark.parametrize(
    "source",
    [
        "",
        "dune",
        "genre:horror",
        "genre:hor",  # a prefix of horror: it matches, so it is no slip
        "genre:xyzzy",  # nothing near: no guess
        'a"b"c',  # a word quoted in part is said, but which split was meant is a guess
        "kind:tv year:2020..2026",
        "genre:a,b+c",  # which grouping was meant is a guess
        "titel",  # a bare word is a title search, never a key
        "nope:dune",  # nothing near `nope`
        "sequel-of.sequel-of:x",  # a relation cannot end a path, and no field is near
        "sequal-of.xyzzy:1",  # one segment near, the other not: the path stays unresolved
        "Mr.Robot: x",  # a dotted title, nothing near
    ],
)
def test_nothing_is_offered_where_nothing_is_wrong_or_nothing_is_near(source: str) -> None:
    assert correct(source, SCHEMA, VOCAB) is None


def test_the_spans_say_where_each_change_landed() -> None:
    found = correct("gnere:horor dune", SCHEMA, VOCAB)
    assert found is not None
    assert [found.text[a:b] for a, b in found.spans] == ["genre", "horror"]
    found = correct("sequal-of.yera:2020", SCHEMA, VOCAB)
    assert found is not None
    assert [found.text[a:b] for a, b in found.spans] == ["sequel-of", "year"]


@pytest.mark.parametrize(
    ("a", "b", "d"),
    [("", "", 0), ("a", "", 1), ("horor", "horror", 1), ("gnere", "genre", 1), ("ab", "ba", 1)],
)
def test_distance_counts_a_swap_as_one_edit(a: str, b: str, d: int) -> None:
    assert distance(a, b) == d == distance(b, a)


def test_nearest_prefers_the_closest_then_the_most_used() -> None:
    pool = (VocabEntry("cart", 1), VocabEntry("care", 9), VocabEntry("dart", 50))
    assert nearest("carx", pool) == "care"  # one edit from both cart and care: care is used more
    assert nearest("cat", (VocabEntry("dog"),)) is None


@settings(max_examples=2000, deadline=None)
@given(_SOURCE | st.text(max_size=40))
def test_every_offer_keeps_the_laws(source: str) -> None:
    found = correct(source, SCHEMA, VOCAB)
    if found is None:
        return
    # In order, apart, and rebuilding the text exactly.
    at, rebuilt = 0, ""
    for change in found.changes:
        assert at <= change.start <= change.end <= len(source)
        rebuilt += source[at : change.start] + change.insert
        at = change.end
    assert rebuilt + source[at:] == found.text
    # Every fault it claims to fix is rarer afterwards.
    before = Counter(d.fault for d in parse(source, SCHEMA).diagnostics)
    after = Counter(d.fault for d in parse(found.text, SCHEMA).diagnostics)
    for fault in {c.reason for c in found.changes if isinstance(c.reason, Fault)}:
        assert after[fault] < before[fault], (source, found.text, fault)
    # A key it offers is a key the schema reads: a field, or a relation inside a path.
    for change in found.changes:
        if change.reason == "field":
            assert (SCHEMA.field(change.insert) or SCHEMA.relation(change.insert)) is not None


@settings(max_examples=1000, deadline=None)
@given(_SOURCE)
def test_a_query_with_nothing_to_report_gets_no_slip_fixed(source: str) -> None:
    """Without a diagnostic, an offer can only be a near-miss key or value, never a rewrite."""
    if parse(source, SCHEMA).diagnostics:
        return
    found = correct(source, SCHEMA, VOCAB)
    assert found is None or all(c.reason in ("field", "value") for c in found.changes)


@pytest.mark.parametrize(
    ("source", "caret", "text"),
    [
        ("genre:horor", 11, None),  # the clause being typed waits
        ("genre:horor", None, "genre:horror"),  # nobody typing: offered
        ("genre:horo", None, None),  # two edits from horror, past the limit for four letters
        ("gnere:horror ", 13, "genre:horror "),  # a finished clause's fix shows at once
        ("gnere:horror kin", 16, "genre:horror kin"),  # only the clause at the caret waits
        ("kind:tv OR ", 11, None),  # an OR waiting for its alternative
        ("genre:horror, ", 14, None),  # a list waiting for its next value
        ("(kind:tv", 8, None),  # a group still open
        ("(kind:tv", None, "(kind:tv)"),
        ("gnere:horror", 3, None),  # a caret inside the clause: it is being edited
        ("sequal-of.year:", 15, None),  # a path being typed waits like any clause
        ("sequal-of.year:2020 ", 20, "sequel-of.year:2020 "),
    ],
)
def test_a_bar_typing_at_the_caret_is_left_alone(
    source: str, caret: int | None, text: str | None
) -> None:
    found = correct(source, SCHEMA, VOCAB, caret)
    assert (found.text if found else None) == text


# --- a typo in one segment of a path ----------------------------------------------------------
def _names(specs: Iterable[Field[Work] | Relation[Work]]) -> list[str]:
    return sorted(name for spec in specs for name in (spec.name, *spec.aliases))


_RELATIONS = _names(SCHEMA.relations.values())
_FIELDS = _names(SCHEMA.fields.values())
_LETTERS = "abcdefghijklmnopqrstuvwxyz-"


@st.composite
def typo(draw: st.DrawFn, word: str) -> str:
    """``word`` one edit away: a character inserted, deleted, replaced, or two swapped."""
    at = draw(st.integers(0, len(word) - 1))
    match draw(st.sampled_from(("insert", "delete", "replace", "swap"))):
        case "insert":
            return word[:at] + draw(st.sampled_from(_LETTERS)) + word[at:]
        case "delete":
            return word[:at] + word[at + 1 :]
        case "replace":
            return word[:at] + draw(st.sampled_from(_LETTERS)) + word[at + 1 :]
        case _:
            at = min(at, len(word) - 2)
            return word[:at] + word[at + 1] + word[at] + word[at + 2 :]


@st.composite
def path_typo(draw: st.DrawFn) -> tuple[str, str]:
    """A path one hop or two deep, and the same path with one segment typed one edit off; the
    edited segment names nothing and still reads as a key (not empty, no leading ``-``)."""
    hops = draw(st.lists(st.sampled_from(_RELATIONS), min_size=1, max_size=2))
    path = [*hops, draw(st.sampled_from(_FIELDS))]
    i = draw(st.integers(0, len(path) - 1))
    edited = draw(typo(path[i]))
    last = i == len(path) - 1
    named = SCHEMA.field(edited) if last else SCHEMA.relation(edited)
    assume(edited != path[i] and named is None and edited[:1] not in ("", "-"))
    return ".".join(path), ".".join([*path[:i], edited, *path[i + 1 :]])


@settings(max_examples=2000, deadline=None)
@given(path_typo())
def test_a_path_with_one_segment_typed_off_is_put_right(paths: tuple[str, str]) -> None:
    """Whatever the nearest names are, the offer is a path the schema reads."""
    _, typed = paths
    found = correct(f"{typed}:x", SCHEMA, VOCAB)
    assert found is not None, typed
    assert Fault.UNKNOWN_FIELD not in {d.fault for d in parse(found.text, SCHEMA).diagnostics}
    assert [c.reason for c in found.changes] == ["field"]
    (change,) = found.changes
    assert distance(fold(typed[change.start : change.end]), fold(change.insert)) <= 1


# --- counted against the rows -----------------------------------------------------------------
_PICK = Vocabulary({"genre": (VocabEntry("cart", 9), VocabEntry("dart", 1))})
_ROWS = (
    Work(title="A", kind="movie", genres=("dart",)),
    Work(title="B", kind="tv", genres=("cart",)),
    Work(title="C", kind="tv", genres=("cart",)),
)


def test_rows_pick_the_value_whose_query_keeps_some() -> None:
    """`gart` is one edit from `cart` (used more) and `dart`; only `dart` is on a movie."""
    picked = correct("kind:movie genre:gart", SCHEMA, _PICK)
    assert picked is not None and picked.text == "kind:movie genre:cart"
    counted = correct("kind:movie genre:gart", SCHEMA, _PICK, rows=_ROWS)
    assert counted is not None and counted.text == "kind:movie genre:dart"
    counted = correct("genre:gart", SCHEMA, _PICK, rows=_ROWS)
    assert counted is not None and counted.text == "genre:cart"  # kept 2 against 1


def test_rows_drop_a_value_that_keeps_nothing_but_not_a_key_or_a_fix() -> None:
    assert correct("kind:game genre:gart", SCHEMA, _PICK, rows=_ROWS) is None
    found = correct("kind:game genre:gart)", SCHEMA, _PICK, rows=_ROWS)
    assert found is not None and found.text == "kind:game genre:gart"  # the stray ) still goes
    found = correct("kind:game gnere:gart", SCHEMA, _PICK, rows=_ROWS)
    assert found is not None and found.text == "kind:game genre:gart"  # the key still is genre


_WORKS = st.builds(
    Work,
    title=st.sampled_from(("A", "B")),
    kind=st.sampled_from(("movie", "tv", "game")),
    genres=st.lists(
        st.sampled_from(("horror", "thriller", "drama", "cart", "dart")), max_size=2
    ).map(tuple),
    cast=st.lists(st.sampled_from(("Zendaya", "Alan Ritchson")), max_size=1).map(tuple),
)
_ROW_VOCAB = VOCAB.merged(_PICK)


@settings(max_examples=1000, deadline=None)
@given(
    _SOURCE
    | st.sampled_from(("kind:movie genre:gart", "gnere:horor kind:tv", "genre:drma,thriler")),
    st.lists(_WORKS, max_size=6),
)
def test_an_offer_counted_against_rows_is_the_plain_offer_with_values_that_keep_some(
    source: str, rows: list[Work]
) -> None:
    plain = correct(source, SCHEMA, _ROW_VOCAB)
    counted = correct(source, SCHEMA, _ROW_VOCAB, rows=rows)
    before = () if plain is None else plain.changes
    after = () if counted is None else counted.changes

    def place(c: Change) -> tuple[int, int, str]:
        return c.start, c.end, str(c.reason)

    # The plain offer with picks swapped or values dropped: keys and fixes all stay.
    assert {place(c) for c in after} <= {place(c) for c in before}
    assert {place(c) for c in before if c.reason != "value"} <= {place(c) for c in after}
    # Each value offered keeps a row, in place of its plain pick among the other plain picks.
    for change in after:
        if change.reason == "value":
            swapped = [change if place(c) == place(change) else c for c in before]
            found = applied(source, swapped)
            assert found is not None and parse(found.text, SCHEMA).filter(rows), source
