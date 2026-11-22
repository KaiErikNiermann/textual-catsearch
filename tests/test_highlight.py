"""Highlights: the parts of a result the query's words were found in.

The table states what gets marked; the properties tie it to the filter, so a result never shows
a mark the filter did not find and a single searched word that kept a row is always marked.
"""

from __future__ import annotations

from itertools import pairwise

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from catalog import SCHEMA, Work
from textual_catsearch import fold, highlights, parse


def marked(source: str, text: str, field: str = "title") -> list[str]:
    return [text[a:b] for a, b in parse(source, SCHEMA).highlights(field, text)]


@pytest.mark.parametrize(
    ("source", "text", "spans"),
    [
        ("out", "Outer Wilds", ["Out"]),
        ("wild out", "Outer Wilds", ["Out", "Wild"]),
        ("o", "Outer Wilds", ["O"]),
        ("er w", "Outer Wilds", ["er", "W"]),  # two words, each looked for on its own
        ('"er w"', "Outer Wilds", ["er W"]),  # one quoted value, spaces and all
        ("title:wilds", "Outer Wilds", ["Wilds"]),
        ("wilds OR dune", "Outer Wilds", ["Wilds"]),
        ("ou ut", "Outer Wilds", ["Out"]),  # overlapping finds merge
        ("dune", "Outer Wilds", []),
        ("-out wild", "Outer Wilds", ["Wild"]),  # an excluded word is not what was found
        ("-(out) wild", "Outer Wilds", ["Wild"]),
        ("-(-out)", "Outer Wilds", ["Out"]),  # excluded twice: asked for
        ("kind:game", "Outer Wilds", []),  # a clause on another field
        ("cafe", "Café", ["Café"]),
        ("cafe", "Café", ["Café"]),  # the accent typed apart goes with its letter
        ("ss", "Straße", ["ß"]),
        ("file", "ﬁle", ["ﬁle"]),
        ("fi", "ﬁle", ["ﬁ"]),
        ("dune", "Ｄｕｎｅ", ["Ｄｕｎｅ"]),
        ('""', "Outer Wilds", []),
        ("", "Outer Wilds", []),
    ],
)
def test_what_is_marked(source: str, text: str, spans: list[str]) -> None:
    assert marked(source, text) == spans


def test_any_text_field_and_an_alias_name_it() -> None:
    assert marked("cast:zen", "Zendaya", "cast") == ["Zen"]
    assert marked("cast:zen", "Zendaya", "actor") == ["Zen"]
    assert marked("zen", "Zendaya", "cast") == []  # bare words search the title


def test_fields_that_match_whole_values_mark_nothing() -> None:
    assert marked("kind:movie", "movie", "kind") == []
    assert marked("out", "Outer Wilds", "nope") == []


def test_the_function_and_the_method_agree() -> None:
    query = parse("out", SCHEMA)
    assert (
        highlights(query.expr, SCHEMA, "title", "Outer Wilds")
        == query.highlights("title", "Outer Wilds")
        == ((0, 3),)
    )


_LETTERS = st.sampled_from(["a", "b", "A", "é", "é", "ß", "ss", "ﬁ", "fi", " ", "Ａ", "​", "😀"])
_TEXT = st.lists(_LETTERS, max_size=12).map("".join)


@settings(max_examples=1500, deadline=None)
@given(_TEXT, _TEXT)
def test_spans_are_in_order_apart_and_each_one_holds_a_word(word: str, text: str) -> None:
    source = f'"{word}"'
    spans = parse(source, SCHEMA).highlights("title", text)
    ends = [x for span in spans for x in span]
    assert ends == sorted(ends)
    assert all(0 <= a < b <= len(text) for a, b in spans)
    assert all(a < b for (_, a), (b, _) in pairwise(spans))
    for a, b in spans:
        assert fold(word) in fold(text[a:b])


@settings(max_examples=1500, deadline=None)
@given(_TEXT, _TEXT)
def test_one_searched_word_that_kept_a_title_is_marked(word: str, text: str) -> None:
    query = parse(f'"{word}"', SCHEMA)
    if fold(word) and query.matches(Work(title=text)):
        assert query.highlights("title", text)
