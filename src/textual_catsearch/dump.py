"""The parsed tree as data: JSON to store, send or edit, and an outline to read.

A query's tree (:attr:`Query.expr`) is already plain dataclasses, built and taken apart like
any other. These are for looking at it from outside Python: :func:`to_json` writes it as the
JSON the TypeScript package reads and writes too, :func:`from_json` reads that back, and
:func:`outline` draws it as a few lines of text, to print while debugging or show in a panel.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Literal, TypedDict, cast

from textual_catsearch.tree import And, Expr, Not, NumRange, Or, Term

__all__ = [
    "JsonBound",
    "JsonExpr",
    "JsonGroup",
    "JsonNot",
    "JsonRange",
    "JsonTerm",
    "from_json",
    "outline",
    "to_json",
]

# A bound is a number, or a string where JSON has no number to write: `took:>1e999` is open
# above infinity, and NaN is no number at all.
type JsonBound = float | Literal["inf", "-inf", "nan"] | None


class JsonRange(TypedDict):
    lo: JsonBound
    hi: JsonBound
    loStrict: bool
    hiStrict: bool


class JsonTerm(TypedDict):
    kind: Literal["term"]
    field: str
    values: list[str]
    ranges: list[JsonRange]
    negated: bool
    absent: bool
    via: list[str]
    every: bool


class JsonGroup(TypedDict):
    kind: Literal["and", "or"]
    parts: list[JsonExpr]


class JsonNot(TypedDict):
    kind: Literal["not"]
    inner: JsonExpr


type JsonExpr = JsonTerm | JsonGroup | JsonNot


# --- to JSON ------------------------------------------------------------------------------
def _as_double(n: float) -> float:
    """A bound as the TypeScript package holds it: an integer one too, as a double."""
    try:
        return float(n)
    except OverflowError:
        return math.inf if n > 0 else -math.inf


def _bound(n: float | None) -> JsonBound:
    if n is None:
        return None
    n = _as_double(n)
    if math.isnan(n):
        return "nan"
    if math.isinf(n):
        return "inf" if n > 0 else "-inf"
    return n


def to_json(expr: Expr) -> JsonExpr:
    """``expr`` as JSON-ready data: dicts, lists, strings, numbers and booleans.

    ``json.dumps`` writes it; :func:`from_json` reads it back to an equal tree, here or in the
    TypeScript package. Bounds are doubles, as JavaScript holds them, so an integer bound past
    2**53 comes back rounded, and an infinite or NaN bound is written as ``"inf"``, ``"-inf"``
    or ``"nan"``.
    """
    match expr:
        case Term():
            return {
                "kind": "term",
                "field": expr.field,
                "values": list(expr.values),
                "ranges": [
                    {
                        "lo": _bound(r.lo),
                        "hi": _bound(r.hi),
                        "loStrict": r.lo_strict,
                        "hiStrict": r.hi_strict,
                    }
                    for r in expr.ranges
                ],
                "negated": expr.negated,
                "absent": expr.absent,
                "via": list(expr.via),
                "every": expr.every,
            }
        case And(parts=parts):
            return {"kind": "and", "parts": [to_json(p) for p in parts]}
        case Or(parts=parts):
            return {"kind": "or", "parts": [to_json(p) for p in parts]}
        case Not(inner=inner):
            return {"kind": "not", "inner": to_json(inner)}


# --- from JSON ----------------------------------------------------------------------------
def _object(data: object, where: str) -> Mapping[str, object]:
    if not isinstance(data, Mapping):
        raise ValueError(f"{where}: expected an object, got {data!r}")
    return cast("Mapping[str, object]", data)


def _list(data: object, where: str) -> Sequence[object]:
    if not isinstance(data, list):
        raise ValueError(f"{where}: expected a list, got {data!r}")
    return cast("list[object]", data)


def _strings(data: object, where: str) -> tuple[str, ...]:
    items = _list(data, where)
    if not all(isinstance(v, str) for v in items):
        raise ValueError(f"{where}: expected a list of strings, got {data!r}")
    return cast("tuple[str, ...]", tuple(items))


def _flag(data: object, where: str) -> bool:
    if not isinstance(data, bool):
        raise ValueError(f"{where}: expected true or false, got {data!r}")
    return data


def _number(data: object, where: str) -> float | None:
    match data:
        case None:
            return None
        case str() as word if word in ("inf", "-inf", "nan"):
            return float(word)
        case bool():
            raise ValueError(f"{where}: expected a number, got {data!r}")
        case int() | float() as n:
            return _as_double(n)
        case _:
            raise ValueError(f"{where}: expected a number, got {data!r}")


def _range(data: object, where: str) -> NumRange:
    o = _object(data, where)
    return NumRange(
        _number(o.get("lo"), f"{where}.lo"),
        _number(o.get("hi"), f"{where}.hi"),
        _flag(o.get("loStrict", False), f"{where}.loStrict"),
        _flag(o.get("hiStrict", False), f"{where}.hiStrict"),
    )


def _term(o: Mapping[str, object], where: str) -> Term:
    field = o.get("field")
    if not isinstance(field, str):
        raise ValueError(f"{where}.field: expected a string, got {field!r}")
    return Term(
        field,
        _strings(o.get("values", []), f"{where}.values"),
        tuple(
            _range(r, f"{where}.ranges[{i}]")
            for i, r in enumerate(_list(o.get("ranges", []), f"{where}.ranges"))
        ),
        _flag(o.get("negated", False), f"{where}.negated"),
        _flag(o.get("absent", False), f"{where}.absent"),
        _strings(o.get("via", []), f"{where}.via"),
        _flag(o.get("every", False), f"{where}.every"),
    )


def _parts(o: Mapping[str, object], where: str) -> tuple[Expr, ...]:
    items = _list(o.get("parts", []), f"{where}.parts")
    return tuple(_from(p, f"{where}.parts[{i}]") for i, p in enumerate(items))


def _from(data: object, where: str) -> Expr:
    o = _object(data, where)
    match o.get("kind"):
        case "term":
            return _term(o, where)
        case "and":
            return And(_parts(o, where))
        case "or":
            return Or(_parts(o, where))
        case "not":
            return Not(_from(o.get("inner"), f"{where}.inner"))
        case kind:
            raise ValueError(f"{where}.kind: expected term, and, or or not, got {kind!r}")


def from_json(data: object) -> Expr:
    """The tree :func:`to_json` wrote, from data as ``json.loads`` gives it.

    A term needs its ``kind`` and ``field``; whatever else it leaves out takes its default (no
    values, no ranges, every flag off), so a tree written by hand stays short. Raises
    :class:`ValueError` naming the first place the data is not a tree.
    """
    return _from(data, "expr")


# --- outline ------------------------------------------------------------------------------
_SURROGATE = re.compile("[\ud800-\udfff]")


def _quoted(value: str) -> str:
    """``value`` as a JSON string, as JavaScript's ``JSON.stringify`` writes it."""
    raw = json.dumps(value, ensure_ascii=False)
    return _SURROGATE.sub(lambda m: f"\\u{ord(m[0]):04x}", raw)


def _js_number(n: float) -> str:
    """``n`` as JavaScript's ``String(n)`` writes it, so both packages draw the same outline."""
    if math.isnan(n):
        return "NaN"
    if math.isinf(n):
        return "∞" if n > 0 else "-∞"
    if n == 0:
        return "0"
    shortest = Decimal(repr(abs(n))).as_tuple()  # repr: the shortest digits that read back
    digits = "".join(map(str, shortest.digits))
    exponent = int(shortest.exponent) + len(digits)  # the value is 0.digits x 10**exponent
    return ("-" if n < 0 else "") + _placed(digits.rstrip("0"), exponent)


def _placed(digits: str, exponent: int) -> str:
    r"""ECMA-262 Number::toString's layout of $0.d_1 \ldots d_k \times 10^{exponent}$: written
    out in full while the decimal point is within 21 places, and as ``d.ddde±x`` past that."""
    k = len(digits)
    if k <= exponent <= 21:
        return digits + "0" * (exponent - k)
    if 0 < exponent <= 21:
        return f"{digits[:exponent]}.{digits[exponent:]}"
    if -6 < exponent <= 0:
        return f"0.{'0' * -exponent}{digits}"
    e = exponent - 1
    mantissa = digits if k == 1 else f"{digits[0]}.{digits[1:]}"
    return f"{mantissa}e{'+' if e > 0 else '-'}{abs(e)}"


def _window(r: NumRange) -> str:
    """``r`` in interval notation: ``[2020, ∞)``, a round bracket at an end it excludes."""
    lo = "-∞" if r.lo is None else _js_number(_as_double(r.lo))
    hi = "∞" if r.hi is None else _js_number(_as_double(r.hi))
    opened = "(" if r.lo is None or r.lo_strict else "["
    closed = ")" if r.hi is None or r.hi_strict else "]"
    return f"{opened}{lo}, {hi}{closed}"


def _line(expr: Expr) -> str:
    match expr:
        case Term():
            words = [
                "term",
                ".".join((*expr.via, expr.field)),
                *map(_quoted, expr.values),
                *map(_window, expr.ranges),
            ]
            flags = {"absent": expr.absent, "negated": expr.negated, "every": expr.every}
            return " ".join(words + [name for name, on in flags.items() if on])
        case And():
            return "and"
        case Or():
            return "or"
        case Not():
            return "not"


def _children(expr: Expr) -> tuple[Expr, ...]:
    match expr:
        case Term():
            return ()
        case And(parts=parts) | Or(parts=parts):
            return parts
        case Not(inner=inner):
            return (inner,)


def _drawn(expr: Expr, lead: str, out: list[str]) -> None:
    children = _children(expr)
    for i, child in enumerate(children):
        last = i == len(children) - 1
        out.append(f"{lead}{'└─ ' if last else '├─ '}{_line(child)}")
        _drawn(child, lead + ("   " if last else "│  "), out)


def outline(expr: Expr) -> str:
    """``expr`` drawn as a tree, one node a line, for reading while debugging.

    A term's line is its field (behind any relations it goes through, dotted, as typed), its
    values as JSON strings, its ranges in interval notation and the flags it has set::

        and
        ├─ term title "out"
        ├─ term kind "game" negated
        └─ or
           ├─ term year [2020, ∞)
           └─ term genre absent

    The same tree gives the same text in both packages. It is for people: to keep a tree or
    read one back, use :func:`to_json`.
    """
    out = [_line(expr)]
    _drawn(expr, "", out)
    return "\n".join(out)
