"""Highlighting: where in a row's text the query's words were found."""

from __future__ import annotations

from textual_catsearch.schema import Schema, TextField
from textual_catsearch.text import fold
from textual_catsearch.tree import And, Expr, Not, Or, Term

__all__ = ["highlights"]


def highlights[Row](
    expr: Expr, schema: Schema[Row], field: str, text: str
) -> tuple[tuple[int, int], ...]:
    """The spans of ``text`` that the query's text clauses on ``field`` match, to mark in a result.

    ``text`` is one of the field's values for a row, as the app shows it: a title, a name. The
    words searched for are the values of the clauses that ask for something to be *there* —
    not under a ``-`` or inside an excluded group, and not reached through a relation, which
    asks about another row. Every word of an ``OR`` counts, since only the ones present are
    found. Found as the filter finds them: folded, so ``out`` marks the ``Out`` of
    *Outer Wilds* and ``cafe`` the ``Café``, and the span covers whole characters of ``text``,
    a letter's accents included.

    Spans are ``(start, end)`` offsets into ``text``, sorted, overlaps merged. Text fields only:
    an enum, number or flag clause matches a whole value, which the app knows how to mark.
    """
    spec = schema.field(field)
    if not isinstance(spec, TextField):
        return ()
    needles = {n for value in _wanted(expr, spec.name) if (n := fold(value))}
    if not needles:
        return ()
    folded, owner = _folded(text)
    found: list[tuple[int, int]] = []
    for needle in needles:
        at = folded.find(needle)
        while at >= 0:
            found.append((owner[at], _end(text, owner[at + len(needle) - 1])))
            at = folded.find(needle, at + 1)
    return _merged(found)


def _wanted(expr: Expr, field: str, positive: bool = True) -> list[str]:
    """The values the expression asks to find in ``field``, where finding them counts for it."""
    match expr:
        case Term():
            here = positive != expr.negated and expr.field == field and not expr.via
            return list(expr.values) if here else []
        case Not(inner=inner):
            return _wanted(inner, field, not positive)
        case And(parts=parts) | Or(parts=parts):
            return [v for p in parts for v in _wanted(p, field, positive)]


def _folded(text: str) -> tuple[str, list[int]]:
    """``text`` folded a character at a time, and for each folded character the offset of the
    character of ``text`` it came from."""
    pieces: list[str] = []
    owner: list[int] = []
    for i, ch in enumerate(text):
        piece = fold(ch)
        pieces.append(piece)
        owner.extend([i] * len(piece))
    return "".join(pieces), owner


def _end(text: str, last: int) -> int:
    """Past the character at ``last``, and past what folds away after it (its accents)."""
    end = last + 1
    while end < len(text) and not fold(text[end]):
        end += 1
    return end


def _merged(spans: list[tuple[int, int]]) -> tuple[tuple[int, int], ...]:
    out: list[tuple[int, int]] = []
    for start, end in sorted(spans):
        if out and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return tuple(out)
