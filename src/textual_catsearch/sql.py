"""SQL for a query: what a database can decide of it, as a WHERE clause with bound values.

The evaluator answers a query over rows in memory. Past a few hundred thousand rows, or rows that
live in a database to begin with, the database should do the first pass: :func:`to_sql` turns
what it can of the query into a WHERE clause that keeps every row the query keeps (a superset),
and says whether it keeps *only* those (``exact``). Where it is not exact, run the query's own
filter over what comes back; the answer is then exactly what :meth:`Query.filter` gives.

What the database is told about the rows is a column map, written by the program (never by the
person typing): for each field that lives in one column, the SQL expression for that column, and
for a flag field, the SQL for each flag. A column holds what the field's accessor returns for the
row: one value, or NULL (or ``''`` for text) when it returns nothing. A field whose accessor
returns several values is left out of the map, and so is a custom field, whose test is code; so
are relation paths. Each of those keeps every row, and the result is not exact.

Text is compared the way the evaluator compares it, folded on both sides: the program registers
:func:`sql_fold` with the database under the name given as ``fold`` (``catsearch_fold``), and
values are bound already folded. Values are only ever bound parameters, never part of the text.
"""

from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final, Literal

from textual_catsearch.evaluate import singles
from textual_catsearch.schema import (
    CustomField,
    EnumField,
    Field,
    FlagField,
    NumberField,
    Schema,
    TextField,
)
from textual_catsearch.text import fold as fold_text
from textual_catsearch.tree import And, Expr, Not, NumRange, Or, Term

__all__ = ["Columns", "Param", "Where", "sql_fold", "to_sql"]

type Param = str | int | float
"""A bound value: folded text, or a number."""

type Columns = Mapping[str, str | Mapping[str, str | None]]
"""Field name to the SQL for its column; for a flag field, flag name to its SQL, or ``None`` for
a flag only the evaluator can answer."""


@dataclass(frozen=True, slots=True)
class Where:
    """A WHERE clause: ``sql`` with a placeholder for each of ``params``, in order.

    ``exact`` is true when it keeps exactly the rows the query keeps; otherwise it keeps more,
    and the query's own filter has to run over what it returns.
    """

    sql: str
    params: tuple[Param, ...]
    exact: bool


def sql_fold(value: object) -> str | None:
    """:func:`fold`, as a database function: NULL stays NULL, anything else is folded as text.

    Register it once per connection, under the name :func:`to_sql` is given as ``fold``::

        conn.create_function("catsearch_fold", 1, sql_fold, deterministic=True)
    """
    match value:
        case None:
            return None
        case str():
            return fold_text(value)
        case bytes():
            return fold_text(value.decode("utf-8", "replace"))
        case _:
            return fold_text(str(value))


# --- clauses -----------------------------------------------------------------------------------
@dataclass(frozen=True, slots=True)
class _Bind:
    value: Param


type _Piece = str | _Bind


@dataclass(frozen=True, slots=True)
class _Clause:
    """SQL as pieces, its values still apart from its text so a discarded branch binds nothing.

    ``constant`` marks the two clauses that fold away when joined: ``TRUE`` and ``FALSE``. A
    clause that is not constant is wrapped in brackets, so one can be joined to another as is.
    """

    pieces: tuple[_Piece, ...]
    exact: bool
    constant: bool | None = None


_TRUE: Final = _Clause(("TRUE",), exact=True, constant=True)
_ANYTHING: Final = _Clause(("TRUE",), exact=False, constant=True)
"""What SQL cannot ask: keep every row, and let the evaluator decide."""
_FALSE: Final = _Clause(("FALSE",), exact=True, constant=False)


def _joined(clauses: Sequence[_Clause], word: str) -> tuple[_Piece, ...]:
    pieces: list[_Piece] = ["("]
    for i, clause in enumerate(clauses):
        pieces.extend((f" {word} ",) if i else ())
        pieces.extend(clause.pieces)
    return (*pieces, ")")


def _all(clauses: Sequence[_Clause]) -> _Clause:
    """Every clause: ``FALSE`` if one is (exactly), and ``TRUE`` drops out."""
    if any(c.constant is False for c in clauses):
        return _FALSE
    exact = all(c.exact for c in clauses)
    rest = [c for c in clauses if c.constant is None]
    if not rest:
        return _TRUE if exact else _ANYTHING
    return _Clause(rest[0].pieces if len(rest) == 1 else _joined(rest, "AND"), exact)


def _any(clauses: Sequence[_Clause]) -> _Clause:
    """Some clause: ``TRUE`` if one is (exactly so if that one is), and ``FALSE`` drops out."""
    if _TRUE in clauses:
        return _TRUE
    if _ANYTHING in clauses:
        return _ANYTHING
    exact = all(c.exact for c in clauses)
    rest = [c for c in clauses if c.constant is None]
    if not rest:
        return _FALSE
    return _Clause(rest[0].pieces if len(rest) == 1 else _joined(rest, "OR"), exact)


def _not(clause: _Clause) -> _Clause:
    """The rows ``clause`` does not keep; only pushed down when ``clause`` is exact, since the
    complement of a superset is no superset of anything."""
    if not clause.exact:
        return _ANYTHING
    if clause.constant is not None:
        return _FALSE if clause.constant else _TRUE
    return _Clause(("(NOT ", *clause.pieces, ")"), exact=True)


# --- leaves ------------------------------------------------------------------------------------
_INT64: Final = (-(2**63), 2**63 - 1)


def _number(value: float) -> Param:
    """A bound a database takes: an integer past 64 bits as the nearest float, or an infinity.

    An integer column holds no value past 64 bits, so the rounded bound answers every row as the
    exact one would.
    """
    if isinstance(value, float) or _INT64[0] <= value <= _INT64[1]:
        return value
    try:
        return float(value)
    except OverflowError:
        return math.inf if value > 0 else -math.inf


def _needles(values: Sequence[str]) -> tuple[str, ...]:
    """Each distinct value folded, but for one with a lone surrogate: a database keeps valid
    text only, so it can hold no such value, and a driver refuses to bind one."""
    folded = dict.fromkeys(fold_text(v) for v in values)
    return tuple(n for n in folded if not any("\ud800" <= c <= "\udfff" for c in n))


def _like(needle: str) -> str:
    escaped = needle.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _text(column: str, values: Sequence[str], fold: str) -> _Clause:
    """A folded substring of the column, for any value; ``''`` holds nothing, as in the rows."""
    if not (needles := _needles(values)):
        return _FALSE
    pieces: list[_Piece] = [f"(COALESCE({column}, '') <> '' AND ("]
    for i, value in enumerate(needles):
        pieces.extend((" OR ",) if i else ())
        pieces.extend((f"{fold}({column}) LIKE ", _Bind(_like(value)), " ESCAPE '\\'"))
    return _Clause((*pieces, "))"), exact=True)


def _enum(column: str, values: Sequence[str], fold: str) -> _Clause:
    """The column, folded, is one of the values, normalised and folded."""
    if not (needles := _needles(values)):
        return _FALSE
    pieces: list[_Piece] = [f"(COALESCE({column}, '') <> '' AND {fold}({column}) IN ("]
    for i, value in enumerate(needles):
        pieces.extend((", ",) if i else ())
        pieces.append(_Bind(value))
    return _Clause((*pieces, "))"), exact=True)


def _within(column: str, ranges: Sequence[NumRange]) -> _Clause:
    def one(r: NumRange) -> _Clause:
        pieces: list[_Piece] = [f"({column} IS NOT NULL"]
        if r.lo is not None:
            pieces.extend((f" AND {column} {'>' if r.lo_strict else '>='} ", _Bind(_number(r.lo))))
        if r.hi is not None:
            pieces.extend((f" AND {column} {'<' if r.hi_strict else '<='} ", _Bind(_number(r.hi))))
        return _Clause((*pieces, ")"), exact=True)

    return _any([one(r) for r in ranges])


def _flags(
    asked: Sequence[str], flags: Mapping[str, object], sql: Mapping[str, str | None]
) -> _Clause:
    """Any asked flag that the field has: its SQL, read with NULL as false."""
    wanted = {fold_text(v) for v in asked}
    return _any(
        [
            _ANYTHING
            if (said := sql[name]) is None
            else _Clause((f"COALESCE(({said}), FALSE)",), True)
            for name in flags
            if fold_text(name) in wanted
        ]
    )


def _nothing[Row](spec: Field[Row], column: str) -> _Clause:
    """The row has nothing under the field (``none``)."""
    match spec:
        case NumberField():
            return _Clause((f"({column} IS NULL)",), exact=True)
        case _:
            return _Clause((f"(COALESCE({column}, '') = '')",), exact=True)


def _value[Row](
    term: Term, spec: Field[Row], mapped: str | Mapping[str, str | None], fold: str
) -> _Clause:
    """Does any of the clause's values hold: :func:`evaluate._holds_value`, in SQL."""
    match spec, mapped:
        case TextField(), str():
            return _text(mapped, term.values, fold)
        case EnumField(normalize=normalize), str():
            return _enum(
                mapped,
                term.values if normalize is None else [normalize(v) for v in term.values],
                fold,
            )
        case NumberField(), str():
            return _within(mapped, term.ranges)
        case FlagField(flags=flags), Mapping():
            return _flags(term.values, flags, mapped)
        case _:  # refused by _checked; nothing else is mapped
            return _ANYTHING


def _asked[Row](
    term: Term, spec: Field[Row], mapped: str | Mapping[str, str | None], fold: str
) -> _Clause:
    """The clause before its sign: ``none`` OR-ed with the values, or for ``+`` AND-ed."""
    if isinstance(spec, FlagField):
        nothing = _FALSE  # a flag field has no values to be absent
    else:
        nothing = _nothing(spec, mapped) if isinstance(mapped, str) else _ANYTHING
    if term.every:
        conditions = [_value(one, spec, mapped, fold) for one in singles(term, spec)]
        return _all([nothing, *conditions] if term.absent else conditions)
    return _any(
        [nothing, _value(term, spec, mapped, fold)]
        if term.absent
        else [_value(term, spec, mapped, fold)]
    )


def _term[Row](term: Term, schema: Schema[Row], columns: Columns, fold: str) -> _Clause:
    spec = schema.field(term.field)
    if spec is None:  # the evaluator answers no, before the sign
        return _TRUE if term.negated else _FALSE
    mapped = columns.get(spec.name)
    if term.via or mapped is None or schema.declared(term.field) is None:
        return _ANYTHING
    clause = _asked(term, spec, mapped, fold)
    return _not(clause) if term.negated else clause


def _clause[Row](expr: Expr, schema: Schema[Row], columns: Columns, fold: str) -> _Clause:
    match expr:
        case Term():
            return _term(expr, schema, columns, fold)
        case And(parts=parts):
            return _all([_clause(p, schema, columns, fold) for p in parts])
        case Or(parts=parts):
            return _any([_clause(p, schema, columns, fold) for p in parts])
        case Not(inner=inner):
            return _not(_clause(inner, schema, columns, fold))


# --- the map, checked --------------------------------------------------------------------------
_NAME: Final = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def _refusal[Row](
    schema: Schema[Row], name: str, mapped: str | Mapping[str, str | None]
) -> str | None:
    """Why ``name`` cannot be mapped to ``mapped``; ``None`` when it can."""
    spec = schema.fields.get(name)
    if spec is None:
        named = schema.declared(name)
        if named is not None:
            return f'"{name}" is an alias of "{named.name}": map the field by its name'
        return f'"{name}" is no field of the schema'
    match spec, mapped:
        case CustomField(), _:
            return f'"{name}" is a custom field: its test is code SQL cannot run, so leave it out'
        case FlagField(flags=flags), Mapping():
            return _flag_refusal(name, tuple(flags), tuple(mapped))
        case FlagField(), _:
            return f'"{name}" is a flag field: map each flag to its SQL'
        case _, str():
            return f'"{name}" is mapped to no SQL' if not mapped.strip() else None
        case _:
            return f'"{name}" holds values, not flags: map it to the SQL for its column'


def _flag_refusal(name: str, flags: Sequence[str], mapped: Sequence[str]) -> str | None:
    """A flag field's map covers its flags and nothing else."""
    if missing := [f for f in flags if f not in mapped]:
        return (
            f'flag field "{name}" has no SQL for {", ".join(missing)}: give each its SQL, or None'
            " (null) to leave it to the evaluator"
        )
    if extra := [f for f in mapped if f not in flags]:
        return f'flag field "{name}" has no flag {", ".join(extra)}'
    return None


def _checked[Row](schema: Schema[Row], columns: Columns, fold: str) -> None:
    if not _NAME.fullmatch(fold):
        raise ValueError(f'fold function "{fold}" is not a plain SQL name')
    for name, mapped in columns.items():
        if (why := _refusal(schema, name, mapped)) is not None:
            raise ValueError(why)


# --- the whole query ---------------------------------------------------------------------------
def to_sql[Row](
    expr: Expr,
    schema: Schema[Row],
    columns: Columns,
    *,
    fold: str = "catsearch_fold",
    placeholder: Literal["?", "$"] = "?",
    first: int = 1,
) -> Where:
    """What a database can decide of ``expr``: exact where it can be, a superset where not.

    ``columns`` maps fields to SQL (see the module docstring); a map that names something the
    schema has no field for, maps a custom field, or leaves out a flag of a flag field, is
    refused with :class:`ValueError`. ``placeholder`` is ``?`` (SQLite, most drivers) or ``$``
    for numbered ones, ``$1`` and on, counted from ``first``.

    A negation or an alternative is pushed down only when what is under it is exact; anything the
    map does not cover keeps every row. With ``exact`` false, filter what comes back with the
    query itself.
    """
    _checked(schema, columns, fold)
    if first < 1:
        raise ValueError(f"$ placeholders count from 1, not {first}")
    clause = _clause(expr, schema, columns, fold)
    text: list[str] = []
    params: list[Param] = []
    for piece in clause.pieces:
        if isinstance(piece, _Bind):
            params.append(piece.value)
            text.append("?" if placeholder == "?" else f"${first + len(params) - 1}")
        else:
            text.append(piece)
    return Where("".join(text), tuple(params), clause.exact)
