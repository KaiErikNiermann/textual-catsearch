"""The drop-in search bar: a completing input over a schema, plus the candidate strip under it.

Everything a screen needs from a category search in one widget. Hand it a :class:`Schema` and
a :class:`Vocabulary`; it completes field names and values as you type, previews the leading
candidate as a dim tail, walks candidates on tab, and posts :class:`SearchBar.Changed` whenever
what the bar *means* changes — the typed text plus the completion it is previewing, already
parsed. The screen filters its rows by that and nothing else::

    def compose(self) -> ComposeResult:
        yield SearchBar(SCHEMA, SCHEMA.vocabulary(self.rows))
        yield DataTable()

    def on_search_bar_changed(self, event: SearchBar.Changed) -> None:
        self.show(event.query.filter(self.rows))

Completion is *previewed* rather than committed: a half-typed ``is:a`` stands for ``is:aging``
with ``ging`` dimmed after the caret, so a partial term never shows an empty result, and what
the results are filtered by is exactly what the bar displays.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable
from typing import Any, ClassVar, override

from rich.highlighter import Highlighter
from rich.style import Style
from rich.text import Text
from textual import on
from textual.app import ComposeResult
from textual.events import DescendantBlur, DescendantFocus
from textual.message import Message
from textual.widget import Widget
from textual.widgets import Input, Static

from textual_catsearch.complete import Suggestion, suggest
from textual_catsearch.correct import Correction, correct
from textual_catsearch.lexer import active_span
from textual_catsearch.parser import parse
from textual_catsearch.query import Diagnostic, Fault, Query, notice_of
from textual_catsearch.schema import Schema, Vocabulary
from textual_catsearch.text import printable
from textual_catsearch.transform import pinned, with_term, without
from textual_catsearch.tree import Term
from textual_catsearch.widgets.completing import WALK_LIMIT, CompletingInput, completion_hint

__all__ = ["SearchBar", "settled"]

OPEN_WHILE_TYPING = frozenset({Fault.UNCLOSED_QUOTE, Fault.UNCLOSED_GROUP})
"""Faults every quote or group has until it is closed: not worth marking while still at the end."""


def settled(
    diagnostics: tuple[Diagnostic, ...], caret: int, typed: int, text: str | None = None
) -> tuple[Diagnostic, ...]:
    """The diagnostics that are not just the text still being typed.

    ``kind:`` is an empty value for exactly as long as the caret sits after its colon, and every
    ``(`` is unclosed until its ``)`` is typed. Marking those would flash a warning on every
    keystroke, so a span ending at the caret, an open quote or group while the caret is at the
    end, and anything in the previewed completion rather than the typed text are left out.
    When the bar is not focused nothing is being typed: pass a caret past the end (``typed + 1``).

    With ``text``, a list's empty last item is still being typed too while only spaces lie
    between it and a caret at the end: ``genre:a, `` is waiting for its next value. An empty
    item further in (``genre:a,,b``) is a slip, and is marked.
    """
    return tuple(
        d
        for d in diagnostics
        if d.end <= typed
        and d.end != caret
        and not (d.fault in OPEN_WHILE_TYPING and caret == typed)
        and not (caret == typed and _list_waiting(d, caret, text))
    )


def _list_waiting(d: Diagnostic, caret: int, text: str | None) -> bool:
    """Is ``d`` the empty last item of a list waiting for its next value at ``caret``?"""
    return (
        d.fault is Fault.EMPTY_ITEM
        and text is not None
        and not text[d.end : caret].strip()
        and text[d.start : d.end].rstrip()[-1:] in (",", "+")
    )


class _Spans(Highlighter):
    """Styles the diagnostics' spans in the input's text (offsets are code points, as Text's)."""

    def __init__(self) -> None:
        self.spans: tuple[tuple[int, int], ...] = ()
        self.style: Style | str = "underline"

    def highlight(self, text: Text) -> None:
        for start, end in self.spans:
            text.stylize(self.style, start, end)


class _QueryMessage(Message):
    """A message carrying the bar's effective text and its parse."""

    def __init__(self, bar: SearchBar[Any], source: str, query: Query[Any]) -> None:
        super().__init__()
        self.bar = bar
        self.source = source
        self.query = query

    @property
    @override
    def control(self) -> SearchBar[Any]:
        return self.bar


class SearchBar[Row](Widget):
    """A query bar that completes against a schema and says what it currently means.

    ``implicit_accept`` (on by default) makes a space or leaving the bar take the previewed
    completion, which is right wherever the bar drives something on screen: the results are
    already filtered by the preview, and dropping it would contradict them. ``fields`` narrows
    which field names are offered. ``show_notices`` puts the parser's diagnostics — an unknown
    field, a ``year:soon`` — on the hint line when there are no candidates to show.
    ``corrections`` puts "did you mean" there before them: the query with its slips fixed
    (:func:`~textual_catsearch.correct`), taken with tab when there is nothing to complete.
    ``rows`` are what the query searches, for that offer to be checked against: of near misses
    equally close, the one whose query keeps more rows is offered, and a value whose query keeps
    none is not. Each candidate costs a parse and a filter on every change, so give it the rows
    on screen rather than a whole database; settable later as :attr:`rows`.
    """

    COMPONENT_CLASSES: ClassVar[set[str]] = {
        "catsearch--diagnostic",
        "catsearch--notice",
        "catsearch--correction",
        "catsearch--correction-change",
    }
    """``catsearch--diagnostic`` styles the text a diagnostic is about, in the input;
    ``catsearch--notice`` the hint line when it reports one; ``catsearch--correction`` a
    correction offered there, and ``catsearch--correction-change`` each change in it."""

    DEFAULT_CSS = """
    SearchBar {
        height: auto;
    }
    SearchBar > .catsearch--diagnostic {
        color: $warning;
        text-style: underline;
    }
    SearchBar > .catsearch--notice {
        color: $warning;
    }
    SearchBar > .catsearch--correction {
        color: $accent;
    }
    SearchBar > .catsearch--correction-change {
        text-style: bold underline;
    }
    SearchBar > CompletingInput {
        height: 1;
        border: none;
        padding: 0 1;
        background: $panel;
    }
    SearchBar > CompletingInput:focus {
        /* Input's own `:focus` rule sets a tall border, and its pseudo-class outranks the rule
           above: restated here, or the one-row input has no row left for the text. */
        border: none;
        background: $panel-lighten-1;
    }
    SearchBar > .catsearch--hint {
        height: 1;
        padding: 0 1;
        color: $text-muted;
        background: $panel;
    }
    """

    class Changed(_QueryMessage):
        """What the bar means changed: ``source`` is the effective text, ``query`` its parse."""

    class Submitted(_QueryMessage):
        """Enter was pressed in the bar."""

    def __init__(
        self,
        schema: Schema[Row],
        vocabulary: Vocabulary | None = None,
        *,
        value: str = "",
        placeholder: str = "",
        fields: frozenset[str] | None = None,
        limit: int = WALK_LIMIT,
        implicit_accept: bool = True,
        show_notices: bool = True,
        corrections: bool = True,
        rows: Iterable[Row] | None = None,
        name: str | None = None,
        id: str | None = None,
        classes: str | None = None,
        disabled: bool = False,
    ) -> None:
        super().__init__(name=name, id=id, classes=classes, disabled=disabled)
        self.schema = schema
        self._vocabulary = vocabulary or Vocabulary()
        self._fields = fields
        self._limit = limit
        self._show_notices = show_notices
        self._corrections = corrections
        self._rows = None if rows is None else tuple(rows)
        self._announced: str | None = None
        self._input = CompletingInput(
            self._suggest,
            value=value,
            placeholder=placeholder,
            implicit_accept=implicit_accept,
            on_tab=self._take_correction,
        )
        self._spans = _Spans()
        self._input.highlighter = self._spans

    @override
    def compose(self) -> ComposeResult:
        yield self._input
        yield Static("", classes="catsearch--hint")

    def on_mount(self) -> None:
        self._input.cursor_position = len(self._input.value)
        self.watch(self._input, "selection", self._caret_moved, init=False)  # the caret
        self._sync()

    @property
    def diagnostics(self) -> tuple[Diagnostic, ...]:
        """What the bar marks: the parse's diagnostics, less what is still being typed."""
        typed = len(self._input.value)
        caret = self._input.cursor_position if self._input.has_focus else typed + 1
        return settled(self.parsed.diagnostics, caret, typed, self._input.value)

    # --- what the bar means --------------------------------------------------------------
    @property
    def input(self) -> CompletingInput:
        """The text field itself."""
        return self._input

    @property
    def source(self) -> str:
        """The typed text plus the completion it is previewing — what results should show."""
        return self._input.effective

    @property
    def parsed(self) -> Query[Row]:
        """:attr:`source`, parsed."""
        return parse(self.source, self.schema)

    @property
    def value(self) -> str:
        """The text as typed, without any preview."""
        return self._input.value

    @value.setter
    def value(self, text: str) -> None:
        """Replace the text and park the caret at the end, so the next keystroke continues it."""
        self._input.ghost = ""
        self._input.value = text
        self._input.cursor_position = len(text)

    @property
    def correction(self) -> Correction | None:
        """The query with its slips fixed, as the hint line offers it; ``None`` when none.

        The clause being typed is left alone until it is done (see :func:`correct`'s caret).
        """
        if not self._corrections:
            return None
        text = self._input.value
        caret = self._input.cursor_position if self._input.has_focus else None
        return correct(text, self.schema, self._vocabulary, caret, self._rows)

    @property
    def rows(self) -> tuple[Row, ...] | None:
        """The rows "did you mean" counts its offer against; ``None`` when it does not."""
        return self._rows

    @rows.setter
    def rows(self, rows: Iterable[Row] | None) -> None:
        """Swap the rows the offer is counted against, and offer again."""
        self._rows = None if rows is None else tuple(rows)
        self._paint_hint()

    @property
    def vocabulary(self) -> Vocabulary:
        return self._vocabulary

    @vocabulary.setter
    def vocabulary(self, vocab: Vocabulary) -> None:
        """Swap the values on offer — the rows changed — and start the offer over."""
        self._vocabulary = vocab
        self._input.candidates = self._suggest

    @property
    def picks(self) -> tuple[Suggestion, ...]:
        """The candidates tab is walking, empty when there are none."""
        return self._input.picks

    def pinned(self, field: str, among: Collection[str] | None = None) -> str | None:
        """The value the bar's query pins ``field`` to — which category tab is lit."""
        return pinned(self.parsed, field, among)

    def pin(self, field: str, value: str, *, among: Collection[str] | None = None) -> None:
        """Rewrite the query so it pins ``field`` to ``value``, every other clause intact.

        What a category tab does. ``among`` limits which existing clauses count as the tab
        being replaced, so pinning ``is:read`` over ``is:unread is:starred`` keeps the star.
        """
        rewritten = with_term(self.parsed, Term(field, (value,)), among=among)
        self.value = f"{rewritten} "

    def unpin(self, field: str, *, among: Collection[str] | None = None) -> None:
        """Rewrite the query so nothing pins ``field`` (the "all" tab), other clauses intact."""
        rewritten = without(self.parsed, field, among=among)
        self.value = f"{rewritten} " if rewritten else ""

    def _correction_first(self) -> bool:
        """Does a correction come before the candidates, on the hint line and for tab?

        When nothing is typed at the caret: the candidates are then every field name, which
        says less than "did you mean". Once something is typed, completing it comes first.
        """
        text, caret = self._input.value, self._input.cursor_position
        start, end = active_span(text, caret)
        nothing = not self._suggest(text, caret)
        return self.correction is not None and (nothing or start == end)

    def _take_correction(self) -> bool:
        """Tab: take the correction on offer when it comes first. True when it was taken."""
        if not self._correction_first() or (found := self.correction) is None:
            return False
        self.value = found.text
        return True

    @override
    def focus(self, scroll_visible: bool = True) -> SearchBar[Row]:
        """Focusing the bar focuses the text field in it."""
        self._input.focus(scroll_visible)
        return self

    # --- plumbing ------------------------------------------------------------------------
    def _suggest(self, source: str, caret: int) -> tuple[Suggestion, ...]:
        return suggest(
            source, caret, self.schema, self._vocabulary, limit=self._limit, fields=self._fields
        )

    @on(Input.Changed)
    @on(CompletingInput.Offered)
    def _on_edit(self, event: Message) -> None:
        event.stop()
        self._sync()

    @on(Input.Submitted)
    def _on_submit(self, event: Input.Submitted) -> None:
        event.stop()
        self.post_message(self.Submitted(self, self.source, self.parsed))

    def on_descendant_focus(self, _: DescendantFocus) -> None:
        self._sync()

    def on_descendant_blur(self, _: DescendantBlur) -> None:
        self._sync()

    def _sync(self) -> None:
        """Repaint the hint, and announce the meaning if it moved."""
        query = self.parsed
        self._paint_hint()
        if self.source != self._announced:
            self._announced = self.source
            self.post_message(self.Changed(self, self.source, query))

    def _caret_moved(self) -> None:
        self._paint_hint()

    def _paint_hint(self) -> None:
        """The candidates, else the diagnostic under the caret, else a summary; marks the spans."""
        if not self.is_mounted:
            return
        shown = self.diagnostics if self._show_notices else ()
        self._mark(shown)
        hint = self.query_one(".catsearch--hint", Static)
        caret = self._input.cursor_position
        here = next((d for d in shown if d.start <= caret <= d.end), None)
        if self._correction_first() and (found := self.correction) is not None:
            hint.update(self._correction_hint(found))
        elif picks := self._input.picks:
            hint.update(completion_hint(picks, self._input.index))
        elif here is not None:  # the caret is on it: say what is wrong with this one
            hint.update(Text(f"? {printable(here.render())}", style=self._notice_style))
        elif notice := notice_of(shown):  # both quote what was typed, so show its controls
            hint.update(Text(f"? {printable(notice)}", style=self._notice_style))
        else:
            hint.update("")

    def _correction_hint(self, found: Correction) -> Text:
        """``did you mean <query>?  ↹``, each change marked. Text pieces, never markup."""
        style = self.get_component_rich_style("catsearch--correction", partial=True)
        changed = self.get_component_rich_style("catsearch--correction-change", partial=True)
        shown = found.text.rstrip()
        hint = Text.assemble(("did you mean ", "dim"))
        at = 0
        for start, end in found.spans:
            stop = min(end, len(shown))
            if stop <= start:
                continue
            hint.append(printable(shown[at:start]), style)
            hint.append(printable(shown[start:stop]), style + changed)
            at = stop
        hint.append(printable(shown[at:]), style)
        return hint.append("?  ", "dim").append("↹", "dim")

    @property
    def _notice_style(self) -> Style:
        return self.get_component_rich_style("catsearch--notice", partial=True)

    def _mark(self, shown: tuple[Diagnostic, ...]) -> None:
        spans = tuple((d.start, d.end) for d in shown)
        if spans != self._spans.spans:
            self._spans.spans = spans
            self._spans.style = self.get_component_rich_style("catsearch--diagnostic")
            self._input.refresh()
