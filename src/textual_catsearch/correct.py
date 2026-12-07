"""Corrections: the query with its slips fixed, for a bar's "did you mean".

The parser never refuses a query; it reads every slip somehow and reports it. This module turns
those reports, and the near misses the parser cannot see, into the query that was probably
meant:

* a key that is no field but is near one (``gnere:`` → ``genre:``), by edit distance to the
  fields' names and aliases;
* a value that matches nothing on offer but is near something that does (``genre:horor`` →
  ``horror``), from the values completion offers for the field;
* each reported slip with an obvious fix: a reserved character quoted, an empty item dropped,
  a partly quoted value joined, ``OR"x"`` spaced to ``OR "x"``, ``none+x`` written ``none,x``, an open quote or group closed, a
  stray ``)`` or a dangling ``OR`` dropped.

A ``,`` and ``+`` mixed in one list gets no correction: which grouping was meant is a guess.
Each change is one edit to the text as typed, so a bar can show exactly what would change.
Corrections are one layer deep: after taking one, correct again.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Final, Literal

from textual_catsearch.lexer import QUOTE, active_span, lex, separated
from textual_catsearch.parser import (
    normalize_quotes,
    parse,
    stepped,
)
from textual_catsearch.query import NOTHING, OR_WORDS, Fault
from textual_catsearch.render import quote, values_of
from textual_catsearch.schema import (
    EnumField,
    Field,
    FlagField,
    Schema,
    TextField,
    VocabEntry,
    Vocabulary,
    unquoted,
)
from textual_catsearch.text import fold

__all__ = ["Change", "Correction", "applied", "correct", "distance", "nearest"]

Reason = Literal["field", "value"] | Fault
"""Why a change is offered: a near-miss ``field`` or ``value``, or the fault it fixes."""

# The slips a clause's values are written out again for, as the parser read them.
_REWRITTEN: Final[tuple[Fault, ...]] = (
    Fault.NONE_AND_VALUE,
    Fault.EMPTY_ITEM,
    Fault.PARTLY_QUOTED,
    Fault.RESERVED,
)
_KEY: Final[re.Pattern[str]] = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_-]*")


@dataclass(frozen=True, slots=True)
class Change:
    """Replace ``[start, end)`` of the text as typed with ``insert``."""

    start: int
    end: int
    insert: str
    reason: Reason


@dataclass(frozen=True, slots=True)
class Correction:
    """The corrected query, and the changes that make it, in order."""

    text: str
    changes: tuple[Change, ...]

    @property
    def spans(self) -> tuple[tuple[int, int], ...]:
        """Where each change's ``insert`` sits in :attr:`text`, to show what changed."""
        out: list[tuple[int, int]] = []
        shift = 0
        for change in self.changes:
            start = change.start + shift
            out.append((start, start + len(change.insert)))
            shift += len(change.insert) - (change.end - change.start)
        return tuple(out)


def correct[Row](
    source: str,
    schema: Schema[Row],
    vocab: Vocabulary | None = None,
    caret: int | None = None,
    rows: Iterable[Row] | None = None,
) -> Correction | None:
    """The query with its slips fixed, or ``None`` when there is nothing to fix.

    ``caret`` is where someone is typing, for a bar: a change in the clause under it waits
    until the clause is done, and so does the close of something still open only spaces
    before a caret at the end (``kind:tv OR ``, ``genre:a, ``, ``(kind:tv``), so ``genre:horo``
    is not corrected on its way to ``horror``. A finished clause's own fix shows at once.

    ``rows`` are what the query searches, as a search engine checks its own suggestion: a
    near-miss key or value is then picked by distance, then by how many rows the corrected
    query keeps, then uses, then code point; a value that would leave no rows is not offered.
    Each pick is counted with the query's other changes made as they are without ``rows``. A
    key keeps its place even when the query keeps nothing, since its value may be what is
    wrong. Fixes of reported slips are offered whatever the rows.
    """
    reader = _Reader(source, schema, vocab or Vocabulary())
    changes = reader.changes()
    if caret is not None:
        changes = tuple(c for c in changes if not _typing(source, caret, c))
    if rows is not None:
        changes = _counted(source, schema, changes, reader.options, tuple(rows))
    return applied(source, changes)


@dataclass(frozen=True, slots=True)
class _Option:
    """A name or value a near-miss change could insert, and what ranks it."""

    distance: int
    uses: int
    value: str  # as compared, for the code-point tie
    insert: str  # as written into the query


def _options(
    word: str, candidates: Sequence[VocabEntry], write: Callable[[str], str] = str
) -> tuple[_Option, ...]:
    """Every candidate a slip away from ``word`` (see :func:`nearest`), the nearest first."""
    needle = fold(word)
    limit = 1 if len(needle) <= 4 else 2
    found = (
        _Option(d, entry.uses, entry.value, write(entry.value))
        for entry in candidates
        if 0 < (d := distance(needle, fold(entry.value))) <= limit
    )
    return tuple(sorted(found, key=lambda o: (o.distance, -o.uses, o.value)))


def _counted[Row](
    source: str,
    schema: Schema[Row],
    changes: Sequence[Change],
    options: Mapping[Change, tuple[_Option, ...]],
    rows: Sequence[Row],
) -> tuple[Change, ...]:
    """``changes`` with each near miss picked again by the rows its query keeps, counted with
    the other changes as they were picked without rows, so no pick depends on the order."""
    out: list[Change] = []
    for i, change in enumerate(changes):
        if not (choices := options.get(change)):
            out.append(change)
        elif picked := _recounted(
            source, schema, (changes[:i], change, changes[i + 1 :]), choices, rows
        ):
            out.append(picked)
    return tuple(out)


def _recounted[Row](
    source: str,
    schema: Schema[Row],
    around: tuple[Sequence[Change], Change, Sequence[Change]],
    choices: tuple[_Option, ...],
    rows: Sequence[Row],
) -> Change | None:
    """The change between ``around``'s others, with the option that ranks first once the rows
    are counted; ``None`` for a value whose every option leaves no rows."""
    before, change, after = around
    scored: list[tuple[int, int, int, str, str]] = []
    for option in choices:
        trial = (*before, replace(change, insert=option.insert), *after)
        kept = len(parse(_text(source, trial), schema).filter(rows))
        if kept or change.reason == "field":
            scored.append((option.distance, -kept, -option.uses, option.value, option.insert))
    return replace(change, insert=min(scored)[4]) if scored else None


def _text(source: str, changes: Sequence[Change]) -> str:
    found = applied(source, changes)
    return source if found is None else found.text


# What a query still being typed has open at its end, rather than wrong.
_STILL_OPEN: Final[frozenset[Reason]] = frozenset(
    {Fault.DANGLING_OR, Fault.EMPTY_ITEM, Fault.UNCLOSED_GROUP, Fault.UNCLOSED_QUOTE}
)


def _typing(source: str, caret: int, change: Change) -> bool:
    """Is ``change`` about what is still being typed at ``caret``?"""
    start, end = active_span(source, caret)
    if start == end and caret != len(source):
        return False
    in_clause = change.start <= end and start <= change.end
    trailing = (
        caret == len(source)
        and change.reason in _STILL_OPEN
        and not source[change.end : caret].strip()
    )
    return in_clause or trailing


def applied(source: str, changes: Sequence[Change]) -> Correction | None:
    """``changes`` made to ``source``, in order; ``None`` when there are none.

    For a bar that holds some changes back, such as those in the clause being typed.
    """
    if not changes:
        return None
    text, at = "", 0
    for change in changes:
        text += source[at : change.start] + change.insert
        at = change.end
    return Correction(text + source[at:], tuple(changes))


def distance(a: str, b: str) -> int:
    """Edits from ``a`` to ``b``: insert, delete, replace, or swap two neighbours.

    The optimal-string-alignment distance $d(i, j) = \\min(d(i-1, j) + 1,\\ d(i, j-1) + 1,\\
    d(i-1, j-1) + [a_i \\ne b_j],\\ d(i-2, j-2) + 1)$, the last term only where $a_i = b_{j-1}$
    and $a_{i-1} = b_j$. Written out rather than taken from a library because the TypeScript
    port has no dependencies and has to give exactly this answer.
    """
    rows = [list(range(len(b) + 1))]
    for i in range(1, len(a) + 1):
        row = [i, *[0] * len(b)]
        for j in range(1, len(b) + 1):
            row[j] = min(rows[-1][j] + 1, row[j - 1] + 1, rows[-1][j - 1] + (a[i - 1] != b[j - 1]))
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                row[j] = min(row[j], rows[-2][j - 2] + 1)
        rows.append(row)
    return rows[-1][-1]


def nearest(word: str, candidates: Sequence[VocabEntry]) -> str | None:
    """The candidate a slip of the keyboard away from ``word``, compared folded.

    One edit for a word of up to four characters, two beyond; the closest wins, then the most
    used, then the first in code-point order. ``None`` when nothing is that close, and for an
    exact match, which is no slip.
    """
    found = _options(word, candidates)
    return found[0].value if found else None


class _Reader[Row]:
    """Walks the tokens as the parser does, keeping the depth that decides which `)` close."""

    def __init__(self, source: str, schema: Schema[Row], vocab: Vocabulary) -> None:
        self.source = source
        self.schema = schema
        self.vocab = vocab
        self.query = parse(source, schema)
        self.options: dict[Change, tuple[_Option, ...]] = {}
        """Every option each near-miss change had, for :func:`correct` to count rows over."""

    def _faults_in(self, start: int, end: int) -> set[Fault]:
        """What the parser reported about this token: a key, a character, or all of it."""
        return {d.fault for d in self.query.diagnostics if start <= d.start and d.end <= end}

    def changes(self) -> tuple[Change, ...]:
        out: list[Change] = []
        depth, before = 0, 0
        for token in lex(normalize_quotes(self.source)):
            raw = self.source[token.start : token.end]
            faults = self._faults_in(token.start, token.end)
            if token.body.is_free("OR") or token.body.is_free("|"):
                if Fault.DANGLING_OR in faults:
                    out.append(Change(before, token.end, "", Fault.DANGLING_OR))
                before = token.end
                continue
            lead, opens = _leads(raw)
            closes = _closers(raw[lead:])
            depth += opens
            taken = min(closes, depth)
            depth -= taken
            out += self._token(token.start, raw, lead, closes, closes - taken, faults)
            before = token.end
        if depth > 0 and any(d.fault is Fault.UNCLOSED_GROUP for d in self.query.diagnostics):
            out.append(
                Change(len(self.source), len(self.source), ")" * depth, Fault.UNCLOSED_GROUP)
            )
        return tuple(sorted(out, key=lambda c: (c.start, c.end)))

    def _token(
        self, at: int, raw: str, lead: int, closes: int, strays: int, faults: set[Fault]
    ) -> list[Change]:
        """The changes inside one token: one layer, the bluntest slip first."""
        end = len(raw) - closes
        if Fault.STRAY_CLOSE in faults and strays > 0:
            return [Change(at + end, at + end + strays, "", Fault.STRAY_CLOSE)]
        if Fault.UNCLOSED_QUOTE in faults:
            return [Change(at + len(raw), at + len(raw), QUOTE, Fault.UNCLOSED_QUOTE)]
        clause = raw[lead:end]
        colon = separated(clause, ":")[0][1]
        if colon >= len(clause):
            return _spaced_or(at + lead, clause, faults)  # a bare word: nothing to be near
        return self._clause(at + lead, clause, colon, faults)

    def _clause(self, start: int, clause: str, colon: int, faults: set[Fault]) -> list[Change]:
        """The changes to a ``key:value`` clause at ``start``: its key, then its values."""
        sign = 1 if clause[:1] in ("-", "!") else 0
        out, spec = self._key(start + sign, clause[sign:colon], faults)
        if spec is None or Fault.MIXED_LIST in faults:
            return out
        value_at = start + colon + 1
        value = clause[colon + 1 :]
        if fixed := next((f for f in _REWRITTEN if f in faults), None):
            return [*out, *self._rewritten(clause, spec, value_at, value, fixed)]
        return [*out, *self._near_values(spec, value_at, value)]

    def _key(
        self, at: int, head: str, faults: set[Fault]
    ) -> tuple[list[Change], Field[Row] | None]:
        """The key at ``at``, and its field: when it names none, each segment of its path that
        names nothing is swapped for the nearest name that fits there (a relation before a
        ``.``, a field at the end), as long as the whole path then resolves."""
        _, spec = stepped(head, self.schema)
        if spec is not None or Fault.UNKNOWN_FIELD not in faults:
            return [], spec
        segments = head.split(".")
        found = [self._near_segment(s, i == len(segments) - 1) for i, s in enumerate(segments)]
        names = [name for name in found if name is not None]
        if len(names) < len(found) or (spec := stepped(".".join(names), self.schema)[1]) is None:
            return [], None
        return self._renamed(at, segments, names), spec

    def _renamed(self, at: int, segments: Sequence[str], names: Sequence[str]) -> list[Change]:
        """A change for each segment of the key at ``at`` its name replaces."""
        out: list[Change] = []
        for i, (segment, name) in enumerate(zip(segments, names, strict=True)):
            if name != segment:
                change = Change(at, at + len(segment), name, "field")
                pool = self._keys() if i == len(segments) - 1 else self._relations()
                self.options[change] = _options(segment, pool)
                out.append(change)
            at += len(segment) + 1
        return out

    def _near_segment(self, segment: str, last: bool) -> str | None:
        """``segment`` if it names a field (``last``) or a relation (before a ``.``); else the
        nearest name that does; else ``None``."""
        if not _KEY.fullmatch(segment):
            return None
        if last:
            found = self.schema.field(segment) is not None
            return segment if found else nearest(segment, self._keys())
        found = self.schema.relation(segment) is not None
        return segment if found else nearest(segment, self._relations())

    def _keys(self) -> list[VocabEntry]:
        return [
            VocabEntry(name)
            for spec in self.schema.fields.values()
            for name in (spec.name, *spec.aliases)
        ]

    def _relations(self) -> list[VocabEntry]:
        return [
            VocabEntry(name)
            for spec in self.schema.relations.values()
            for name in (spec.name, *spec.aliases)
        ]

    def _rewritten(
        self, clause: str, spec: Field[Row], at: int, value: str, fault: Fault
    ) -> list[Change]:
        """The value written out as the parser read it: what quoting or a dropped item fixes."""
        read = parse(clause, self.schema).terms
        if len(read) != 1 or read[0].field != spec.name:
            return []
        term = read[0]
        if fault is Fault.NONE_AND_VALUE:
            term = replace(term, every=False)  # `none+x` can never hold; `none,x` was meant
        written = values_of(term, self.schema)
        return [] if written == value else [Change(at, at + len(value), written, fault)]

    def _near_values(self, spec: Field[Row], at: int, value: str) -> list[Change]:
        """Each value that matches nothing on offer, swapped for the nearest that does."""
        if not isinstance(spec, TextField | EnumField | FlagField):
            return []
        pool = [entry for entry, _ in self.schema.completions(spec.name, self.vocab)]
        if not pool:
            return []
        extra = unquoted(spec)
        out: list[Change] = []
        for lo, hi in separated(value, "," if "+" in extra else ",+"):
            segment = value[lo:hi]
            core = segment.strip()
            if options := _near_misses(spec, core, pool, extra):
                left = lo + len(segment) - len(segment.lstrip())
                change = Change(at + left, at + left + len(core), options[0].insert, "value")
                self.options[change] = options
                out.append(change)
        return out


def _near_misses[Row](
    spec: Field[Row], core: str, pool: Sequence[VocabEntry], extra: str
) -> tuple[_Option, ...]:
    """The values on offer ``core`` was probably meant to be, if it matches nothing on offer."""
    if not core or not _whole(core):
        return ()
    word = core.strip(QUOTE)
    if word.casefold() == NOTHING or _offered(spec, word, pool):
        return ()
    return _options(word, pool, lambda value: quote(value, extra))


def _spaced_or(at: int, clause: str, faults: set[Fault]) -> list[Change]:
    """``OR"dune"`` read as one word, ``ORdune``: a quote typed against the ``OR`` before it.
    The space it was missing makes the ``OR`` an alternative again."""
    joined = next((w for w in OR_WORDS if clause.startswith(w + QUOTE)), None)
    if Fault.PARTLY_QUOTED not in faults or joined is None:
        return []
    return [Change(at + len(joined), at + len(joined), " ", Fault.PARTLY_QUOTED)]


def _leads(raw: str) -> tuple[int, int]:
    """How long the run of group openers leading a token is (`(`, `-(`, `!(`), and how many."""
    i = opens = 0
    while True:
        j = i + 1 if raw[i : i + 1] in ("-", "!") and raw[i + 1 : i + 2] == "(" else i
        if raw[j : j + 1] != "(":
            return i, opens
        i, opens = j + 1, opens + 1


def _closers(raw: str) -> int:
    """How many `)` end the text, unless it ends inside an open quote, where they are text."""
    if raw.count(QUOTE) % 2:
        return 0
    return len(raw) - len(raw.rstrip(")"))


def _whole(core: str) -> bool:
    """Is the value unquoted, or quoted whole? A value quoted in part is reported elsewhere."""
    return QUOTE not in core or (
        core.startswith(QUOTE) and core.endswith(QUOTE) and core.count(QUOTE) == 2
    )


def _offered[Row](spec: Field[Row], word: str, pool: Sequence[VocabEntry]) -> bool:
    """Does ``word`` match anything on offer, compared as the field compares it?"""
    match spec:
        case TextField():
            return any(fold(word) in fold(entry.value) for entry in pool)
        case EnumField(normalize=normalize):
            wanted = fold(word if normalize is None else normalize(word))
            return any(fold(entry.value) == wanted for entry in pool)
        case _:
            return any(fold(entry.value) == fold(word) for entry in pool)
