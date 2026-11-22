"""Corrections: what "did you mean" offers, and the laws every offer keeps.

The table states each offer in full. The properties hold for any query the grammar generator
makes: an offer's changes rebuild its text, never overlap, only ever make the faults they claim
to fix rarer, and only ever name keys and values the schema takes.
"""

from __future__ import annotations

from collections import Counter

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from catalog import SCHEMA
from test_props import _SOURCE  # pyright: ignore[reportPrivateUsage] — the shared generator
from textual_catsearch import Fault, VocabEntry, Vocabulary, parse
from textual_catsearch.correct import correct, distance, nearest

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
    ],
)
def test_nothing_is_offered_where_nothing_is_wrong_or_nothing_is_near(source: str) -> None:
    assert correct(source, SCHEMA, VOCAB) is None


def test_the_spans_say_where_each_change_landed() -> None:
    found = correct("gnere:horor dune", SCHEMA, VOCAB)
    assert found is not None
    assert [found.text[a:b] for a, b in found.spans] == ["genre", "horror"]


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
    # A key it offers is a key the schema reads.
    for change in found.changes:
        if change.reason == "field":
            assert SCHEMA.field(change.insert) is not None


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
    ],
)
def test_a_bar_typing_at_the_caret_is_left_alone(
    source: str, caret: int | None, text: str | None
) -> None:
    found = correct(source, SCHEMA, VOCAB, caret)
    assert (found.text if found else None) == text
