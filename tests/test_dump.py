"""The tree as data: JSON that reads back to the same tree, and an outline to read.

Both packages answer the same outlines and JSON (the shared spec's ``outline``, ``parse`` and
``render`` cases); these pin the format and the reader's handling of hand-written trees.
"""

from __future__ import annotations

import json
import math

import pytest
from hypothesis import given, settings

from catalog import SCHEMA
from test_props import _SOURCE  # pyright: ignore[reportPrivateUsage] — the shared generator
from textual_catsearch import And, Not, NumRange, Or, Term, from_json, outline, parse, to_json


def test_the_outline_draws_one_node_a_line() -> None:
    expr = parse("out -kind:game (year:2020.. OR genre:none) tag:a+b", SCHEMA).expr
    assert outline(expr) == "\n".join(
        [
            "and",
            '├─ term name "out"',
            '├─ term kind "game" negated',
            "├─ and",
            "│  └─ or",
            '│     ├─ term year "2020.." [2020, ∞)',
            "│     └─ term genre absent",
            '└─ term tag "a" "b" every',
        ]
    )


def test_ranges_are_intervals_a_round_bracket_where_an_end_is_left_out() -> None:
    ranges = (
        NumRange(1, 2),
        NumRange(1, 2, lo_strict=True, hi_strict=True),
        NumRange(None, 0.5),
        NumRange(1e21, math.inf),
        NumRange(math.nan, None),
        NumRange(10**400, None),  # an integer past any double: infinite, as JavaScript holds it
    )
    assert outline(Term("year", ranges=ranges)) == (
        "term year [1, 2] (1, 2) (-∞, 0.5] [1e+21, ∞] [NaN, ∞) [∞, ∞)"
    )


def test_values_are_json_strings_and_relations_lead_the_field() -> None:
    term = Term("year", ('say "hi"', "\n"), via=("parent", "series"))
    assert outline(term) == 'term parent.series.year "say \\"hi\\"" "\\n"'
    assert outline(Not(Or((Term("a"), Term("b"))))) == "not\n└─ or\n   ├─ term a\n   └─ term b"


@settings(max_examples=400, deadline=None)
@given(_SOURCE)
def test_json_reads_back_to_the_same_tree(source: str) -> None:
    expr = parse(source, SCHEMA).expr
    assert from_json(json.loads(json.dumps(to_json(expr)))) == expr


def test_bounds_json_cannot_write_are_strings() -> None:
    term = Term("took", ranges=(NumRange(math.inf, None), NumRange(None, -math.inf)))
    data = to_json(term)
    assert data["kind"] == "term"
    assert [(r["lo"], r["hi"]) for r in data["ranges"]] == [("inf", None), (None, "-inf")]
    assert from_json(data) == term


def test_a_hand_written_tree_leaves_out_its_defaults() -> None:
    data = {"kind": "or", "parts": [{"kind": "term", "field": "kind", "values": ["tv"]}]}
    assert from_json(data) == Or((Term("kind", ("tv",)),))
    assert from_json({"kind": "and"}) == And()


@pytest.mark.parametrize(
    ("data", "message"),
    [
        ([], "expr: expected an object"),
        ({"kind": "xor"}, "expr.kind: expected term, and, or or not"),
        ({"kind": "term"}, "expr.field: expected a string"),
        (
            {"kind": "and", "parts": [{"kind": "term", "field": "a", "values": [1]}]},
            "expr.parts[0].values",
        ),
        ({"kind": "term", "field": "a", "ranges": [{"lo": True}]}, "expr.ranges[0].lo"),
        ({"kind": "term", "field": "a", "negated": "yes"}, "expr.negated: expected true or false"),
        ({"kind": "not"}, "expr.inner: expected an object"),
    ],
)
def test_data_that_is_no_tree_says_where(data: object, message: str) -> None:
    with pytest.raises(ValueError, match=message.replace("[", r"\[").replace("]", r"\]")):
        from_json(data)
