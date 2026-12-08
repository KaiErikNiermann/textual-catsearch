# Textual widgets

The Python package ships four widgets for [Textual](https://textual.textualize.io/) apps. `SearchBar` is the one most apps want: a text field that completes against a schema as you type, a strip of candidates and diagnostics under it, and a message carrying the parsed query. `CompletingInput`, `TextInput` and `Cycle` are the parts it is made of, usable on their own in forms.

All four import from the package root:

```python
from textual_catsearch import CompletingInput, Cycle, SearchBar, TextInput
```

The widgets need Textual and nothing else needs it: the package imports them on first use, so a program that only parses queries never loads Textual. Everything below assumes a `Schema` and a `Vocabulary` as built in the [quickstart](../guide/quickstart.md) and described in [the query language](../guide/usage.md).

## A search bar over a table

```python
from dataclasses import dataclass

from textual.app import App, ComposeResult
from textual.widgets import DataTable, Static

from textual_catsearch import EnumField, FlagField, NumberField, Schema, SearchBar, TextField


@dataclass(frozen=True)
class Book:
    title: str
    author: str
    year: int
    format: str
    read: bool = False


BOOKS = [
    Book("The Dispossessed", "Ursula K. Le Guin", 1974, "paperback", read=True),
    Book("Dune", "Frank Herbert", 1965, "hardcover"),
]

SCHEMA: Schema[Book] = Schema(
    [
        TextField("title", lambda b: b.title, complete=False),
        TextField("author", lambda b: b.author, aliases=("by",)),
        EnumField("format", lambda b: b.format, choices=("hardcover", "paperback", "ebook")),
        NumberField("year", lambda b: b.year),
        FlagField("is", {"read": lambda b: b.read, "unread": lambda b: not b.read}),
    ],
    bare="title",
)


class Library(App[None]):
    def compose(self) -> ComposeResult:
        yield SearchBar(SCHEMA, SCHEMA.vocabulary(BOOKS), placeholder="search books")
        yield DataTable[str]()
        yield Static(id="count")

    def on_mount(self) -> None:
        self.query_one(DataTable).add_columns("Title", "Author", "Year")
        self.show(BOOKS)
        self.query_one(SearchBar).focus()

    def on_search_bar_changed(self, event: SearchBar.Changed) -> None:
        self.show(event.query.filter(BOOKS))

    def on_search_bar_submitted(self) -> None:
        self.query_one(DataTable).focus()

    def show(self, rows: list[Book]) -> None:
        table = self.query_one(DataTable)
        table.clear()
        for b in rows:
            table.add_row(b.title, b.author, str(b.year))
        self.query_one("#count", Static).update(f"{len(rows)}/{len(BOOKS)}")


Library().run()
```

The app never reads the bar's text. It asks `event.query` for the rows it keeps, and the bar posts a new event whenever the answer could differ. A larger runnable app, with category keys and relations, is [`examples/books.py`](https://github.com/KaiErikNiermann/textual-catsearch/blob/master/examples/books.py): `poetry run python examples/books.py`.

## SearchBar

`SearchBar[Row]` is generic in the row type of its schema. Only the schema is required.

| Argument | Default | Meaning |
| --- | --- | --- |
| `schema` | required | the `Schema` queries are parsed and completed against |
| `vocabulary` | empty `Vocabulary` | the values on offer after `field:`, usually `schema.vocabulary(rows)` |
| `value` | `""` | the initial text, with the caret placed at its end |
| `placeholder` | `""` | the text shown while the bar is empty |
| `fields` | `None` | a `frozenset` of field names; when given, it is passed to `suggest` as `fields=` to narrow which field names are offered |
| `limit` | `40` | how many candidates Tab can walk through (`WALK_LIMIT`) |
| `implicit_accept` | `True` | a space typed at the end, or leaving the bar, takes the previewed completion |
| `show_notices` | `True` | underline diagnostics in the text and report them on the hint line |
| `corrections` | `True` | offer "did you mean" on the hint line, see [Did you mean](#did-you-mean) |
| `rows` | `None` | the rows the query searches, to check the offer against; settable as `bar.rows`, see [Did you mean](#did-you-mean) |
| `name`, `id`, `classes`, `disabled` | as for any Textual widget | passed to `Widget` |

Pass the vocabulary again, rebuilt, whenever the rows change (see [Updating the vocabulary](#updating-the-vocabulary)).

These properties and methods are the rest of the API:

| Member | Meaning |
| --- | --- |
| `value` | the text as typed, without any preview; assigning replaces the text and parks the caret at the end |
| `source` | the typed text plus the completion it is previewing: what results should show |
| `parsed` | `source`, parsed into a `Query` |
| `picks` | the candidates Tab is walking, as a tuple of `Suggestion`; empty when there are none |
| `diagnostics` | the diagnostics the bar marks, as a tuple of `Diagnostic` |
| `correction` | the `Correction` the hint line offers, or `None` |
| `vocabulary` | the values on offer; assigning swaps them and starts the offer over |
| `input` | the `CompletingInput` inside the bar |
| `pin`, `unpin`, `pinned` | category tabs, see [Category tabs](#category-tabs) |
| `focus()` | focuses the text field inside the bar |

### Messages

The bar posts two messages. Both carry `bar` (the widget), `source` (the effective text, the typed text plus the previewed completion) and `query` (that text parsed against the schema), and both have `bar` as their `control`, so `@on(SearchBar.Changed, "#search")` selectors work.

| Message | Handler | Posted when |
| --- | --- | --- |
| `SearchBar.Changed` | `on_search_bar_changed` | `source` differs from the last one announced: a keystroke, a taken or walked completion, a preview appearing or going away, a program assigning `value` |
| `SearchBar.Submitted` | `on_search_bar_submitted` | Enter is pressed in the bar |

`Changed` is also posted once when the bar mounts, with the initial text, so a handler that paints results needs no separate first paint (the example above paints once in `on_mount` anyway, to be independent of message order). The bar stops the `Input.Changed`, `Input.Submitted` and `CompletingInput.Offered` messages of the field inside it, so an app only sees the two above.

Because `source` includes the preview, results follow what the bar displays. A half-typed `is:u` stands for `is:unread`, so the table already shows the unread books, and a partial term never produces an empty result.

### Completion preview and Tab

While you type, the bar offers candidates for the token under the caret: field names at the start of a token, values after `field:`. The leading value candidate is previewed as a dim tail after the caret. The tail is only an offer: it is not in `value` until it is taken, so typing is never fought.

| Key | Effect |
| --- | --- |
| Tab | take the offered completion; pressing Tab again steps to the next candidate and rewrites it in place, wrapping at the end |
| Shift+Tab | the same walk backwards |
| space (at the end of the text) | take the preview, when `implicit_accept` is on |
| Enter | post `Submitted` |
| Ctrl+Backspace, Alt+Backspace, Ctrl+H | delete the word to the left (see [TextInput](#textinput)) |

A candidate is previewed as a dim tail only when all of these hold:

- the caret is at the end of the text;
- something has been typed for the candidate to extend;
- the candidate is a value, not a field name;
- its text begins with exactly what was typed, case included.

Anything else is not previewed, but is still listed on the hint line and taken by Tab: a field name such as `author:`, a candidate that has to rewrite what was typed (one that differs in case, say), or a caret in the middle of the text.

The walk follows the token as it was typed, not as it was last rewritten, so a second Tab keeps stepping through the same list. Typing, or moving the caret, ends the walk. A token with a sole candidate has nowhere to cycle, so the next Tab moves on to the next stage: `gen` becomes `genre:`, and the next Tab offers its values.

With `implicit_accept=False` neither the space nor leaving the bar takes the preview, and the text stays as typed. Leave it on wherever the bar drives something visible, as the preview is already filtering the results and dropping it would contradict them. Turn it off where the typed text is what matters.

### The hint line

Under the field is a one-line `Static` with the class `catsearch--hint`. It shows, in order of priority:

1. "did you mean" with the corrected query, when one is offered and nothing is typed at the caret (see [Did you mean](#did-you-mean)).
2. The candidate strip, when there are candidates: `↹` and up to six labels at once (`HINT_WIDTH`), the active one reversed, the window scrolling with the selection, and `n/total` when there is more than one. For `format:` it reads `↹ hardcover  paperback  ebook  1/3`.
3. When there are none and the caret sits on a marked span, a `?` and the diagnostic for that span, such as `? nosuch: not a field — searched as text`.
4. Otherwise, a `?` and the summary of the marked diagnostics (`notice_of`).
5. Otherwise, nothing.

Candidates win over notices, so a diagnostic shows once the bar has nothing to offer: after a space following a bad clause the strip lists field names again, and the notice returns when the caret is on the clause or the text has no completions.

### Did you mean

With `corrections` (on by default) the bar offers the query with its slips fixed, from `correct`: the hint line reads `did you mean genre:drama?  ↹`, each change in `catsearch--correction-change`. `bar.correction` gives what is offered.

- It fixes a key or value one or two keystrokes from one the schema takes, and each reported slip with an obvious fix. The [web guide's table](web.md#did-you-mean) lists them with examples; `gnere:dramma` offers `genre:drama`, and `sequal-of.yera:` offers `sequel-of.year:` (a relation before each `.`, a field at the end).
- Tab takes it when nothing is typed at the caret, where the candidates would only be every field name. Once something is typed, Tab completes it as before, and the offer comes back when that clause is done.
- The clause under the caret is never corrected while it is being typed.

Give the bar `rows`, the rows the query searches, and the offer is checked against them as a search engine checks its own suggestion:

| Case | Offered |
| --- | --- |
| near misses equally close | the one whose query keeps more rows: `genre:crime tag:crama` offers `tag:crime`, not the more used `tag:drama`, when no crime row is also drama |
| a value whose query would keep no rows | nothing |
| a key whose query would keep no rows | still offered, since its value may be what is wrong |
| the fix of a reported slip | always offered |

Each candidate costs one parse and one filter, so give it the rows on screen, not a whole database. With three slips, the TypeScript port's `correct` took 0.1 ms without rows, 0.6 ms over 1,000 and 5.1 ms over 10,000 (tinybench, `just bench`, Node 26 on a Ryzen 9 9900X3D). The Python port was not measured.

### Notices

With `show_notices=True` each marked diagnostic's span is drawn in the text with the `catsearch--diagnostic` style (underlined, in the warning colour by default) and reported on the hint line. With `show_notices=False` nothing is marked and the hint line carries only candidates.

`SearchBar.diagnostics` is what is marked, which is the parse's diagnostics less what is still being typed:

- a span that ends at the caret (`kind:` is an empty value for as long as the caret is after its colon);
- an unclosed quote or group while the caret is at the end of the text;
- anything in the previewed completion rather than the typed text.

When the bar does not have focus nothing is being typed, so all of the typed text's diagnostics are marked. The property reports what the bar marks even with `show_notices=False`; only the display is off.

### Category tabs

A category tab is an edit to the query, so pressing one shows its syntax in the bar and the user can refine it by typing.

| Call | Effect |
| --- | --- |
| `bar.pin(field, value, among=None)` | rewrite the query so `field` is pinned to `value`, every other clause intact; the text then ends with a space |
| `bar.unpin(field, among=None)` | rewrite the query so nothing pins `field`, which is the "all" tab; an empty result clears the bar |
| `bar.pinned(field, among=None)` | the value the query pins `field` to, or `None`: which tab is lit |

Only a clause in the top level conjunction counts as pinning: `is:unread OR is:starred` pins nothing, as lighting a tab for it would claim the view is narrower than it is. `among` names the tab values, so that other values of the same field are left alone: pinning `is:read` over `is:unread is:starred` keeps `is:starred`. `none` is never taken for a tab.

```python
from typing import cast

from textual.app import App, ComposeResult
from textual.widgets import Tab, Tabs

from textual_catsearch import SearchBar

CATEGORIES = ("unread", "read")


class Tabbed(App[None]):
    def compose(self) -> ComposeResult:
        yield Tabs(Tab("All", id="all"), Tab("Unread", id="unread"), Tab("Read", id="read"))
        yield SearchBar(SCHEMA, SCHEMA.vocabulary(BOOKS), id="search")

    @property
    def search(self) -> SearchBar[Book]:
        return cast("SearchBar[Book]", self.query_one("#search", SearchBar))

    def on_tabs_tab_activated(self, event: Tabs.TabActivated) -> None:
        tab = event.tab.id
        if tab == "all":
            self.search.unpin("is", among=CATEGORIES)
        elif tab is not None and self.search.pinned("is", CATEGORIES) != tab:
            self.search.pin("is", tab, among=CATEGORIES)

    def on_search_bar_changed(self, event: SearchBar.Changed) -> None:
        self.query_one(Tabs).active = self.search.pinned("is", CATEGORIES) or "all"
```

The second handler keeps the lit tab in step with what is typed: typing `is:read` by hand lights Read, and deleting it lights All. The check in the first handler stops the two handlers from feeding each other. `pin`, `unpin` and `pinned` call the package's `with_term`, `without` and `pinned` functions, which are available without Textual for other front ends.

### Marking results

`Query.highlights(field, text)` gives the spans of `text`, one of a text field's values for a row, that the query's words match: `out` marks the `Out` of *Outer Wilds*, folded as the filter folds (`cafe` finds `Café`), and only from clauses that ask for something to be there. With Rich, style them on the cell:

```python
from rich.text import Text


def show(self, rows: list[Book], query: Query[Book]) -> None:
    table = self.query_one(DataTable)
    table.clear()
    for b in rows:
        title = Text(b.title)
        for start, end in query.highlights("title", b.title):
            title.stylize("reverse", start, end)
        table.add_row(title, b.author, str(b.year))
```

Offsets are code points, as Python indexes strings. Only text fields are marked; an enum, number or flag clause matches a whole value.

### Updating the vocabulary

A `Vocabulary` is a snapshot of the values in the rows. When the rows change, build a new one and assign it:

```python
def on_rows_changed(self) -> None:
    self.query_one(SearchBar).vocabulary = SCHEMA.vocabulary(self.rows)
```

The assignment starts the offer over, so the strip and the preview reflect the new values at once. The text and caret are untouched.

### Styling

The bar sets its look in `DEFAULT_CSS`: a one-row field with no border on the `$panel` background (`$panel-lighten-1` while focused), a hint line in `$text-muted`, `$warning` for diagnostics and notices, and `$accent` with bold underlined changes for a correction. An app's own CSS takes precedence over a widget's `DEFAULT_CSS`, so override with the same selectors. The component classes style text the bar draws itself:

| Selector | Styles |
| --- | --- |
| `SearchBar > .catsearch--diagnostic` | the span of text a diagnostic is about, in the field |
| `SearchBar > .catsearch--notice` | the hint line when it reports a diagnostic |
| `SearchBar > .catsearch--correction` | a correction offered on the hint line |
| `SearchBar > .catsearch--correction-change` | each change in it |
| `SearchBar > CompletingInput` | the field; `:focus` for the focused state |
| `SearchBar > .catsearch--hint` | the hint line, which holds the candidate strip and the notices |

```python
class Styled(App[None]):
    CSS = """
    SearchBar > .catsearch--diagnostic { color: red; text-style: underline; }
    SearchBar > .catsearch--notice { color: red; }
    SearchBar > CompletingInput { background: darkblue; }
    """
```

The first four are the component classes the widget declares in `COMPONENT_CLASSES` (`catsearch--diagnostic`, `catsearch--notice`, `catsearch--correction`, `catsearch--correction-change`); the last two are an ordinary child type and class and are styled like any other widget.

## CompletingInput

`CompletingInput(suggester, *, value="", placeholder="", id=None, classes=None, implicit_accept=False)` is the field inside `SearchBar`, usable on its own. It previews and walks as described above, but takes its candidates from any function with the signature `(text, caret) -> Sequence[Suggestion]`, best first, and the splice is whatever each `Suggestion` says (`start` and `end` mark the text it replaces).

The default for `implicit_accept` is `False` here, unlike the bar's, because in a plain field a space or leaving the field would swallow a deliberate freeform value that happens to be a prefix of a known one. A space also does nothing special in the middle of a value: `Vince Gilligan` has a space in it.

| Member | Meaning |
| --- | --- |
| `candidates` | the suggester; assigning a new one starts the offer over, for a field whose vocabulary depends on a control beside it |
| `ghost` | the dim tail, or `""` |
| `effective` | the value plus the previewed completion, when one is on screen |
| `picks`, `index` | the candidates being walked and which is active |
| `accept_ghost()` | write the tail into the value; returns whether there was one |
| `CompletingInput.Offered` | posted when `effective` changes; `message.input` is the field |

### Form fields

`field_suggester(schema, field, vocab, *, limit=40)` builds a suggester that completes a whole form field against one query field's values. A candidate replaces everything typed, since the box holds a single value, and it is scoped to the field: a `director` box offering an actor would suggest a name that cannot be right. Freeform text is still accepted. The detail of each candidate is the field's label and the number of rows using the value.

```python
from textual_catsearch import CompletingInput, Cycle, TextInput
from textual_catsearch.widgets.completing import field_suggester


class Form(App[None]):
    def compose(self) -> ComposeResult:
        vocab = SCHEMA.vocabulary(BOOKS)
        yield CompletingInput(
            field_suggester(SCHEMA, "author", vocab), placeholder="author", id="author"
        )
        yield TextInput(placeholder="title", id="title")
        yield Cycle(["paperback", "hardcover", "ebook"], id="format")

    def on_cycle_changed(self, event: Cycle.Changed) -> None:
        self.format = event.value
```

Typing `Ur` in the author box previews `Ursula K. Le Guin` as a dim tail and Tab takes it. Typing `fr` has no tail, as the candidate `Frank Herbert` differs in case, but Tab still takes it and the box then reads `Frank Herbert`. A name that is not in the vocabulary, such as `Vince`, is left as typed. `field_suggester` is exported from `textual_catsearch.widgets.completing`, with `Suggester`, `completion_hint`, `WALK_LIMIT` and `HINT_WIDTH`.

## TextInput

`TextInput` is Textual's `Input` with two changes, which `CompletingInput` and so `SearchBar` inherit.

- It deletes the word to the left on Ctrl+Backspace, Ctrl+H and Alt+Backspace (Textual binds the first and the last to deleting rightwards). Three chords are bound because the terminal decides which arrives:

  | Chord | Arrives |
  | --- | --- |
  | Ctrl+Backspace | only under the kitty keyboard protocol |
  | Ctrl+H | on terminals that cannot tell Ctrl+Backspace from a plain Backspace |
  | Alt+Backspace | everywhere |

- It scrolls the caret back into view after a paste, which Textual alone leaves out of sight when the pasted text is wider than the field was.

## Cycle

`Cycle(values, *, index=0, id=None)` is a focusable left and right picker over a short, closed list, drawn as `◂ value ▸`. Left or `h` steps back, right or `l` steps forward, wrapping at both ends. It writes nothing anywhere: it posts `Cycle.Changed` with `value`, the label now showing, and the app decides what that means. The message is also posted once when the widget mounts, so a handler sees the initial value.

| Member | Meaning |
| --- | --- |
| `values` | the labels, as a tuple |
| `index` | the selected position, reactive; assigning it moves the selection and posts `Changed` |
| `value` | the selected label |

An empty list, or an `index` outside it, raises `ValueError` on construction. A negative `index` counts from the end, so `-1` is the last.

## Casting from query_one

`query_one(SearchBar)` returns a plain `SearchBar` to type checkers: Textual checks the type with `isinstance`, which cannot take a parameterised generic such as `SearchBar[Book]`. Cast the result to get the row type back:

```python
from typing import cast

search = cast("SearchBar[Book]", self.query_one(SearchBar))
```

The quoted type is never evaluated at runtime. Keep it in one property of the app, as the tabs example does, so the cast is written once.
