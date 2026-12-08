"""An Input that completes as you type: a dim tail to preview, tab to take, tab again to walk.

A query bar and a form field want the same thing from a text box: while you type, show what
the leading candidate would make of it; on tab, take it; on tab again, walk to the next one.
They differ only in *where* the candidates come from and how an accepted one is spliced back
— a query bar replaces the token under the caret, a form field replaces the whole value — so
that difference is the one thing injected, as a ``suggester``.

The offer is never written into the value until it is taken. Typing is therefore never
fought: the only thing that changes underneath is the dim tail and whatever the owning
screen does with :class:`CompletingInput.Offered`.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import ClassVar, override

from rich.text import Text
from textual import events
from textual.binding import Binding, BindingType
from textual.message import Message

from textual_catsearch.complete import Suggestion, apply, rank_values
from textual_catsearch.lexer import QUOTE, separated
from textual_catsearch.schema import Schema, Vocabulary
from textual_catsearch.text import printable
from textual_catsearch.widgets.inputs import TextInput

__all__ = [
    "HINT_WIDTH",
    "WALK_LIMIT",
    "CompletingInput",
    "Suggester",
    "completion_hint",
    "field_suggester",
]

Suggester = Callable[[str, int], Sequence[Suggestion]]
"""Candidates for ``(text, caret)``, best first."""

WALK_LIMIT = 40  # how many candidates tab will walk through
HINT_WIDTH = 6  # how many of them the hint line shows at once


def field_suggester[Row](
    schema: Schema[Row], field: str, vocab: Vocabulary, *, limit: int = WALK_LIMIT
) -> Suggester:
    """Complete a whole field value against one query field's vocabulary.

    For a form field holding a single value — an author, a tag — so the candidate replaces
    everything typed rather than a token within it. Scoped to the field, because a
    ``director`` box offering an actor suggests a name that provably cannot be right; freeform
    text is still accepted, and becomes a candidate itself once the vocabulary has it.
    """

    def suggest(text: str, _caret: int) -> Sequence[Suggestion]:
        return tuple(
            Suggestion(
                insert=entry.value,
                label=entry.value,
                detail=f"{detail} · {entry.uses}" if entry.uses else detail,
                start=0,
                end=len(text),
            )
            for entry, detail in rank_values(schema, field, vocab, text.strip(), limit=limit)
        )

    return suggest


def _typed_value(token: str) -> str:
    """What has been typed of the value at the end of ``token``, without quotes or padding.

    The text after the token's last unquoted ``:`` and then its last unquoted ``,`` or ``+``:
    empty for ``format:``, ``genre:drama,``, ``genre:drama, `` and ``genre:drama+``, and
    ``le gu`` for ``author:"le gu``.
    """
    after_key = token[separated(token, ":")[-1][0] :]
    segment = after_key[separated(after_key, ",+")[-1][0] :]
    return segment.strip().strip(QUOTE)


def completion_hint(picks: Sequence[Suggestion], active: int) -> Text:
    """The candidate strip: a window onto the list, with the active one picked out."""
    # scroll the window with the selection so a long list stays walkable
    first = max(0, min(active - HINT_WIDTH // 2, len(picks) - HINT_WIDTH))
    # Text pieces, never markup: a label is the data's (a JSON key, a directory name), and
    # `[/x]` in one raised MarkupError and closed the app; `[link=...]` made a live link. And
    # printable, since an escape sequence in one went to the terminal as it was.
    hint = Text.assemble(("↹", "dim"), " ")
    for i, p in enumerate(picks[first : first + HINT_WIDTH]):
        if i:
            hint.append("  ")
        hint.append(printable(p.label), "reverse" if i + first == active else "dim")
    if len(picks) > 1:
        hint.append("  ").append(f"{active + 1}/{len(picks)}", "dim")
    return hint


@dataclass(slots=True)
class _Walk:
    """An in-progress tab walk through the completions for one token.

    Anchored to the text as *typed* (``origin``): applying a pick never moves the anchor,
    so a second tab keeps stepping through the same list rather than re-deriving from its
    own output — a fresh lookup after tab filled ``is:`` in as ``is:available`` matches
    only "available", which would collapse the list and stall the walk.

    ``value``/``caret`` are what the field looked like after the last apply; if either has
    drifted, the user typed something and the walk is over. ``chosen`` separates a pick
    the user has taken from one merely being offered as a dim tail, which is what decides
    whether the next tab steps on or takes what is on screen.
    """

    picks: tuple[Suggestion, ...]
    index: int
    origin: str
    origin_caret: int
    value: str
    caret: int
    chosen: bool = False


class CompletingInput(TextInput):
    """An Input that offers a completion as a dim tail; tab takes it, tab again walks.

    Tab is always the explicit way to take an offer. ``implicit_accept`` adds the two
    quiet ones — a space, and leaving the field — which are right only where the offer is
    driving something the reader can see (the query bar filters by it, so dropping it
    would contradict the screen). Where the field is only text, they would swallow a
    deliberate freeform value that happens to be a prefix of a known one.

    Its word-delete chords come from :class:`~textual_catsearch.widgets.inputs.TextInput`, so
    a field that completes and one that does not edit alike.
    """

    BINDINGS: ClassVar[list[BindingType]] = [
        Binding("tab", "complete(1)", "Complete", show=False),
        Binding("shift+tab", "complete(-1)", "Complete back", show=False),
    ]

    class Offered(Message):
        """The live offer changed — what the field now stands for is ``input.effective``."""

        def __init__(self, input: CompletingInput) -> None:
            super().__init__()
            self.input = input

        @property
        @override
        def control(self) -> CompletingInput:
            return self.input

    def __init__(
        self,
        suggester: Suggester,
        *,
        value: str = "",
        placeholder: str = "",
        id: str | None = None,
        classes: str | None = None,
        implicit_accept: bool = False,
        on_tab: Callable[[], bool] | None = None,
    ) -> None:
        super().__init__(value=value, placeholder=placeholder, id=id, classes=classes)
        self._suggester = suggester
        self._implicit_accept = implicit_accept
        # Asked first on tab; True means it was taken (the query bar takes a correction there).
        self._on_tab = on_tab
        self._walk: _Walk | None = None
        self._announced: str | None = None

    @property
    def candidates(self) -> Suggester:
        """Where candidates come from. Re-pointing it starts the offer over.

        Settable because a field's vocabulary can depend on a control beside it: a row picking
        `director` should complete against directors, and picking `composer` a keystroke later
        should complete against composers — and because the vocabulary itself changes when
        the data does.
        """
        return self._suggester

    @candidates.setter
    def candidates(self, suggester: Suggester) -> None:
        self._suggester = suggester
        self._walk = None
        self.refresh_offer()

    # --- what the field currently stands for -------------------------------------
    @property
    def ghost(self) -> str:
        """The completion rendered dim after the caret; empty when there is none."""
        return self._suggestion

    @ghost.setter
    def ghost(self, text: str) -> None:
        self._suggestion = text

    @property
    def _extends_value(self) -> bool:
        return len(self.ghost) > len(self.value) and self.ghost.startswith(self.value)

    @property
    def ghosting(self) -> bool:
        """Is a completion tail actually on screen? The same test Textual renders by."""
        return self.has_focus and self._extends_value

    @property
    def effective(self) -> str:
        """The value plus the completion it is offering — what the field means right now."""
        return self.ghost if self.ghosting else self.value

    @property
    def picks(self) -> tuple[Suggestion, ...]:
        """The candidates tab is walking, empty when there are none."""
        return self._walk.picks if self._walk is not None and self.has_focus else ()

    @property
    def index(self) -> int:
        """Which of :attr:`picks` is active."""
        return self._walk.index if self._walk is not None else 0

    def accept_ghost(self) -> bool:
        """Commit the dim tail into the value. ``True`` if there was one to commit.

        Deliberately not conditioned on focus: the last thing a blurring field does is
        accept, and by then Textual has already taken the focus away.
        """
        if not self._extends_value:
            return False
        self.value = self.ghost
        self.cursor_position = len(self.value)
        return True

    # --- the walk ----------------------------------------------------------------
    def _live_walk(self) -> _Walk | None:
        """The walk in progress, if the field still looks the way it did when we set it."""
        walk = self._walk
        if walk is None or self.value != walk.value or self.cursor_position != walk.caret:
            return None
        return walk

    def _fresh_walk(self) -> _Walk | None:
        picks = tuple(self._suggester(self.value, self.cursor_position))
        if not picks:
            return None
        return _Walk(
            picks=picks,
            index=0,
            origin=self.value,
            origin_caret=self.cursor_position,
            value=self.value,
            caret=self.cursor_position,
        )

    def _ghost_for(self, walk: _Walk) -> str | None:
        """The text the active pick would produce, when it only *extends* what was typed.

        Only an extension can be painted as the dim tail, and only what is painted is
        allowed to count — so the offer and the display are the same string or there is no
        offer at all. A pick that has to rewrite what was typed (a quoted name, a canonical
        field, a caret parked mid-text) is spliced in by tab instead.
        """
        pick = walk.picks[walk.index]
        if pick.kind != "value" or walk.origin_caret != len(walk.origin):
            return None
        if pick.start == pick.end or not _typed_value(walk.origin[pick.start : walk.origin_caret]):
            # Nothing has been typed for the candidate to extend. An empty field means
            # "nothing", not "the first name in the list", and offering one there turns
            # leaving the field into a way to fill it in by accident. The same holds for an
            # empty value in a query: `format:` and `genre:drama, ` ask for nothing yet.
            return None
        candidate = apply(walk.origin, pick)
        extends = candidate.startswith(walk.origin) and len(candidate) > len(walk.origin)
        return candidate if extends else None

    def refresh_offer(self) -> None:
        """Derive (or keep) the walk for the text under the caret and paint its tail.

        Typing never writes into the field — a completion nobody asked for stays an offer.
        Once tab has taken a pick there is nothing left to offer: the value is there in
        full, and a tail would only repeat it in grey.
        """
        if not self.has_focus:
            # The tail stops being painted the moment focus goes, so keeping it would mean
            # standing for something invisible. Where the offer is driving something —
            # the query bar's results — taking it keeps what was on screen; where the
            # field is just text, dropping it keeps what was actually typed.
            if not (self._implicit_accept and self.accept_ghost()):
                self.ghost = ""
                self._announce()
            return
        if (walk := self._live_walk()) is None:
            self._walk = walk = self._fresh_walk()
            if walk is None:
                self.ghost = ""
                self._announce()
                return
        self.ghost = "" if walk.chosen else (self._ghost_for(walk) or "")
        self._announce()

    def _announce(self) -> None:
        if self._announced != self.effective:
            self._announced = self.effective
            self.post_message(self.Offered(self))

    def action_complete(self, delta: int = 1) -> None:
        """Take the offered completion, then walk: tab again for the next candidate.

        Tab writes the pick into the field rather than only re-pointing the dim tail — the
        tail is a hint, and a hint you cannot pick up leaves the value to be finished by
        hand. So the first tab takes what is on screen (shift+tab takes the one before it)
        and each tab after that steps to the next candidate, rewriting in place. The caret
        lands at the end, ready to carry on typing.
        """
        if self._tab_handled(delta):
            self._walk = None
            return
        if (walk := self._live_walk() or self._fresh_walk()) is None:
            self._walk = None
            return
        # An already-taken pick is stepped off; one merely offered is taken as it stands,
        # unless the walk is going backwards, which has nothing to step back onto yet.
        if walk.chosen or delta < 0:
            walk.index = (walk.index + delta) % len(walk.picks)
        walk.chosen = True
        self._walk = walk
        self._write(walk)

    def _tab_handled(self, delta: int) -> bool:
        """Did the bar's own tab handler take a forward tab that no walk had taken yet?"""
        live = self._live_walk()
        chosen = live is not None and live.chosen
        return delta > 0 and not chosen and self._on_tab is not None and self._on_tab()

    def _write(self, walk: _Walk) -> None:
        """Write ``walk``'s current pick into the field, the caret at its end."""
        pick = walk.picks[walk.index]
        self.ghost = ""
        self.value = apply(walk.origin, pick)
        self.cursor_position = pick.start + len(pick.insert)
        walk.value, walk.caret = self.value, self.cursor_position
        # A sole completion has nowhere to cycle, so end the walk: the next tab then
        # re-derives and moves on to the next stage — `gen` -> `genre:` -> its values.
        self._walk = None if len(walk.picks) == 1 else walk
        self.refresh_offer()

    # --- events ------------------------------------------------------------------
    def on_input_changed(self) -> None:
        """Re-offer on every edit.

        Hung off the message rather than the value watcher because a watcher runs *inside*
        the assignment, before Textual has moved the caret — and an offer derived from a
        caret one character behind is no offer at all. A widget receives its own posted
        messages before they bubble, so this still lands before the owning screen sees the
        change, and whatever it does with the new value already sees the matching offer.
        """
        self.refresh_offer()

    def on_focus(self) -> None:
        """Textual clears the tail when the field takes focus — put it back afterwards.

        Deferred because this handler runs *before* `Input._on_focus` does the clearing:
        both are dispatched from the same event, subclass first.
        """
        self.call_later(self.refresh_offer)

    def on_blur(self) -> None:
        if self._implicit_accept:
            self.accept_ghost()

    @override
    async def _on_key(self, event: events.Key) -> None:
        # Where a space ends the token — the query bar — it reads as "take what I can
        # see". Where the field holds one value it means nothing of the sort: `Vince
        # Gilligan` has a space in it, and accepting on the way through would leave the
        # first candidate for `Vince` with ` Gilligan` stuck on the end.
        if self._implicit_accept and event.character == " " and self.cursor_at_end:
            self.accept_ghost()
        await super()._on_key(event)
