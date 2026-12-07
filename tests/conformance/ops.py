"""One case in, one JSON answer out: the operations the spec holds both implementations to.

``js/test/harness/ops.ts`` is the TypeScript twin and must answer every case identically. A
case is ``{"op": <name>, ...arguments}``; offsets in and out are code points, as Python counts
them (the TypeScript harness converts to and from UTF-16). Numbers JSON cannot carry
(infinities, NaN) are written as strings, so a range read from ``took:>1e999`` survives.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable, Mapping, Sequence
from typing import Any, cast

from conformance.schemas import SchemaName, columns, made_rows, rows, schema, vocabulary
from textual_catsearch import (
    Diagnostic,
    Suggestion,
    Term,
    active_span,
    apply,
    correct,
    fold,
    from_json,
    lex,
    outline,
    parse,
    pinned,
    quote,
    rank_values,
    render,
    suggest,
    to_json,
    to_sql,
    with_term,
    without,
)
from textual_catsearch.parser import open_groups
from textual_catsearch.text import word_prefixed

__all__ = ["OPS", "run"]

type Json = Any
type Case = Mapping[str, Json]


def _diagnostic(d: Diagnostic) -> Json:
    return {
        "fault": d.fault.value,
        "text": d.text,
        "start": d.start,
        "end": d.end,
        "reason": d.reason,
        "message": d.render(),
    }


def _suggestion(s: Suggestion) -> Json:
    return {
        "insert": s.insert,
        "label": s.label,
        "detail": s.detail,
        "start": s.start,
        "end": s.end,
        "kind": s.kind,
    }


# --- the operations ------------------------------------------------------------------------
def _name(case: Case) -> SchemaName:
    return case["schema"]


def _fold(case: Case) -> Json:
    return fold(case["text"])


def _fold_block(case: Case) -> Json:
    """Every code point in ``[start, end)`` folded alone: a digest, so a whole plane fits.

    Surrogates are skipped, and so are the ``unassigned`` ranges the case lists: what the
    reference's Unicode version had not assigned yet. Normalisation comes from the JS engine,
    whose Unicode may be newer, and a character the reference cannot know is no disagreement.
    """
    skip = [range(a, b + 1) for a, b in case.get("unassigned", ())]
    digest = hashlib.sha256()
    for cp in range(case["start"], case["end"]):
        if not 0xD800 <= cp <= 0xDFFF and not any(cp in r for r in skip):
            digest.update(fold(chr(cp)).encode("utf-8") + b"\n")
    return digest.hexdigest()


def _word_prefixed(case: Case) -> Json:
    return word_prefixed(case["value"], fold(case["needle"]))


def _lex(case: Case) -> Json:
    return [
        {"runs": [[text, quoted] for text, quoted in t.body.runs], "start": t.start, "end": t.end}
        for t in lex(case["source"])
    ]


def _active_span(case: Case) -> Json:
    return list(active_span(case["source"], case["cursor"]))


def _parse(case: Case) -> Json:
    s = schema(_name(case))
    query = parse(case["source"], s, empty_as_text=case.get("emptyAsText", False))
    return {
        "expr": to_json(query.expr),
        "diagnostics": [_diagnostic(d) for d in query.diagnostics],
        "notice": query.notice,
        "rendered": render(query.expr, s),
        "text": query.text,
        "unknownFields": list(query.unknown_fields),
        "isEmpty": query.is_empty,
    }


def _match(case: Case) -> Json:
    name = _name(case)
    query = parse(case["source"], schema(name))
    return [i for i, row in enumerate(rows(name)) if query.matches(row)]


def _highlights(case: Case) -> Json:
    query = parse(case["source"], schema(_name(case)))
    return [list(span) for span in query.highlights(case["field"], case["text"])]


def _render(case: Case) -> Json:
    return render(from_json(case["expr"]), schema(_name(case)))


def _outline(case: Case) -> Json:
    return outline(from_json(case["expr"]))


def _quote(case: Case) -> Json:
    return quote(case["value"], case.get("extra", ""))


def _correct(case: Case) -> Json:
    """``rows`` is ``true`` for the spec's rows, or a list of rows of the case's own."""
    name = _name(case)
    vocab, counted = vocabulary(name), rows(name) if case.get("rows") is True else None
    given: Json = case.get("rows")
    if isinstance(given, list):  # rows of the case's own, and their values
        counted = made_rows(name, cast("list[dict[str, Any]]", given))
        vocab = schema(name).vocabulary(counted)
    found = correct(case["source"], schema(name), vocab, case.get("caret"), counted)
    if found is None:
        return None
    return {
        "text": found.text,
        "changes": [
            {"start": c.start, "end": c.end, "insert": c.insert, "reason": str(c.reason)}
            for c in found.changes
        ],
    }


def _param(value: str | float) -> Json:
    """A bound value, tagged so text that reads as a number stays text; numbers as doubles."""
    if isinstance(value, str):
        return {"text": value}
    if math.isinf(value):
        return {"number": "inf" if value > 0 else "-inf"}
    return {"number": float(value)}


def _sql(case: Case) -> Json:
    """``columns`` is the spec's map for the schema unless the case brings its own."""
    name = _name(case)
    try:
        where = to_sql(
            parse(case["source"], schema(name)).expr,
            schema(name),
            case.get("columns", columns(name)),
            placeholder=case.get("placeholder", "?"),
            first=case.get("first", 1),
        )
    except ValueError as refused:
        return {"error": str(refused)}
    return {"sql": where.sql, "params": [_param(p) for p in where.params], "exact": where.exact}


def _suggest(case: Case) -> Json:
    name = _name(case)
    fields = case.get("fields")
    found = suggest(
        case["source"],
        case["cursor"],
        schema(name),
        vocabulary(name) if case.get("vocab", True) else None,
        limit=case.get("limit", 8),
        fields=None if fields is None else frozenset(fields),
    )
    return [{**_suggestion(s), "applied": apply(case["source"], s)} for s in found]


def _rank(case: Case) -> Json:
    name = _name(case)
    ranked = rank_values(
        schema(name), case["field"], vocabulary(name), case["needle"], limit=case.get("limit", 8)
    )
    return [[entry.value, entry.uses, detail] for entry, detail in ranked]


def _vocabulary(case: Case) -> Json:
    vocab = vocabulary(_name(case))
    return {
        "entries": [[k, [[e.value, e.uses] for e in v]] for k, v in vocab.entries.items()],
        "keys": [[e.value, e.uses] for e in vocab.keys],
    }


def _completions(case: Case) -> Json:
    name = _name(case)
    return [
        [entry.value, entry.uses, detail]
        for entry, detail in schema(name).completions(case["field"], vocabulary(name))
    ]


def _among(case: Case) -> Sequence[str] | None:
    return case.get("among")


def _pinned(case: Case) -> Json:
    query = parse(case["source"], schema(_name(case)))
    return pinned(query, case["field"], _among(case))


def _with_term(case: Case) -> Json:
    query = parse(case["source"], schema(_name(case)))
    term = from_json(case["term"])
    if not isinstance(term, Term):
        raise TypeError("with_term needs a term")
    return with_term(query, term, among=_among(case))


def _without(case: Case) -> Json:
    query = parse(case["source"], schema(_name(case)))
    return without(query, case["field"], among=_among(case))


def _open_groups(case: Case) -> Json:
    return open_groups(case["source"])


OPS: Mapping[str, Callable[[Case], Json]] = {
    "fold": _fold,
    "fold_block": _fold_block,
    "word_prefixed": _word_prefixed,
    "lex": _lex,
    "active_span": _active_span,
    "parse": _parse,
    "match": _match,
    "render": _render,
    "outline": _outline,
    "quote": _quote,
    "suggest": _suggest,
    "correct": _correct,
    "sql": _sql,
    "highlights": _highlights,
    "rank": _rank,
    "vocabulary": _vocabulary,
    "completions": _completions,
    "pinned": _pinned,
    "with_term": _with_term,
    "without": _without,
    "open_groups": _open_groups,
}


def run(case: Case) -> Json:
    """The reference answer to one case."""
    return OPS[case["op"]](case)
