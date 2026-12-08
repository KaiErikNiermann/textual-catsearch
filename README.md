# textual-catsearch

[![npm](https://img.shields.io/npm/v/catsearch)](https://www.npmjs.com/package/catsearch)

Discord-style category search for [Textual](https://textual.textualize.io/) apps. You declare the fields your rows have; you get a query language over them, filtering, and a search bar that completes field names and values as you type.

**Docs and live demo:** <https://kaierikniermann.github.io/textual-catsearch/>

```
author:"le guin" year:1960..1980 -is:read
(format:ebook OR format:hardcover) genre:sci-fi
follows.title:dune series:none
```

The bar previews the leading completion as a dim tail (so `is:u` already filters as `is:upcoming`), tab takes it, tab again walks to the next candidate, shift+tab walks back, and a space or leaving the bar accepts what is shown.

## Install

```sh
poetry add textual-catsearch   # or: pip install textual-catsearch
```

Requires Python 3.13+ and Textual 8.

## Quick start

```python
from dataclasses import dataclass

from textual.app import App, ComposeResult
from textual.widgets import DataTable

from textual_catsearch import EnumField, FlagField, NumberField, Schema, SearchBar, TextField


@dataclass(frozen=True)
class Book:
    title: str
    author: str
    year: int
    format: str
    read: bool = False


SCHEMA: Schema[Book] = Schema(
    [
        TextField("title", lambda b: b.title, complete=False),
        TextField("author", lambda b: b.author, aliases=("by",)),
        EnumField("format", lambda b: b.format, choices=("hardcover", "paperback", "ebook")),
        NumberField("year", lambda b: b.year),
        FlagField("is", {"read": lambda b: b.read, "unread": lambda b: not b.read}),
    ],
    bare="title",  # which field bare words search
)


class Library(App[None]):
    def compose(self) -> ComposeResult:
        yield SearchBar(SCHEMA, SCHEMA.vocabulary(BOOKS))
        yield DataTable()

    def on_search_bar_changed(self, event: SearchBar.Changed) -> None:
        rows = event.query.filter(BOOKS)
        ...  # repaint the table
```

A complete, runnable version is in [`examples/books.py`](examples/books.py): `poetry run python examples/books.py`.

<!-- docs:guide:start (docs/guide/usage.md includes from here to the end marker) -->

## The language

| Syntax | Meaning |
| --- | --- |
| `dune messiah` | bare words search the `bare` field; every word must match |
| `author:herbert` | a field; comma-separated values are alternatives (`genre:sci-fi,fantasy`), and a space beside a comma keeps the list going (`cast:"Ada", "Grace"`) |
| `genre:sci-fi+fantasy` | values joined by `+` must all hold: the rows tagged both, as `(genre:sci-fi) (genre:fantasy)` |
| `author:"Le Guin"` | quotes make one value; `""` inside quotes is a literal quote; a quote against a word joins it (`a"b c"` is `ab c`), and is reported |
| `-genre:horror`, `!genre:horror` | negation |
| `a OR b`, `a \| b` | alternation, binding tighter than juxtaposition: `a OR b c` is `(a OR b) c` |
| `(…)`, `-(…)` | grouping, and negating a group |
| `year:2020..2026`, `year:>=2020`, `year:<1970` | ranges on number fields |
| `series:none` | rows with nothing under the field: `None`, no values, `''`, or for a number NaN |
| `follows.year:<1970` | ask the question of the rows a relation leads to |

A key written twice ORs (`format:ebook format:hardcover` is `format:ebook,hardcover`, and `genre:drama genre:sci-fi+fantasy` is `genre:drama OR genre:sci-fi+fantasy`); different keys AND. A field whose accessor returns several values matches a value when any of them does, so `genre:sci-fi` asks "is sci-fi among the genres", `,` asks "is one of these", and `+` "are all of these"; each value is compared as it would be alone (a substring for a `TextField`, equality for an `EnumField`, a range for a `NumberField`). One list is one or the other: `genre:a,b+c` is reported and read as the `,` list, with `+` as a character, so group them instead (`(genre:a,b) genre:c+d`). Spaces beside a separator end nothing, so `genre:a + b`, `genre:a, b` and `genre:a ,b` are the lists they look like. A field that declares `+` as its own (`unquoted="+"`, a regex field) keeps it as a character; there, quote a value to keep a following `+word` apart (`re:"a+" +b`). The parser never raises: an unknown field is searched as text, a half-typed `kind:` constrains nothing, and every recovery is reported as a `Diagnostic` (`query.notice` gives one line for a status bar; the `SearchBar` shows it on its hint line).

## Field kinds

| Kind | Matches | Completes from |
| --- | --- | --- |
| `TextField(name, get)` | case- and accent-insensitive substring | values on the rows, plus `choices` |
| `EnumField(name, get, normalize=…, closed=…)` | case- and accent-insensitive equality; `normalize` maps synonyms; with `closed=True` the `choices` are the whole set, and a value outside them (after `normalize`) is an `invalid-value` diagnostic naming them, so `priority:urgent` says why it keeps nothing | values on the rows, plus `choices` |
| `NumberField(name, get)` | range containment | a hand-built `Vocabulary`, if any |
| `FlagField(name, {flag: predicate})` | named predicates (`is:read`) | the flag names |
| `CustomField(name, test, empty=…, unquoted=…, check=…, every=…)` | `test(row, value)` decides; `check(value)` may say why a value cannot be used, reported as an `invalid-value` diagnostic on the value; with `every=True` the values are conditions that must all hold rather than alternatives | `choices` or a hand-built `Vocabulary` |
| `Relation(name, follow)` | a path step: `name.field:value` | offered as `name.` |

Accessors may return one value, an iterable of values, or `None`; a lone string is one value, never its characters. Every field takes `aliases=` and `detail=` (the label shown next to its completions). `Schema` refuses names claimed twice, aliases that shadow a field, and names that cannot be typed as a key.

`Schema.vocabulary(rows)` counts each value once per row, merges spellings that fold together, and ranks by use; rebuild it when the rows change and assign it to `SearchBar.vocabulary`.

## Dynamic fields

Some rows carry keys the app cannot list in advance: a log line's `status=` or `"http": {"status": ...}`, a record's labels, a JSON document's properties. `Schema(..., dynamic=make)` lets a query name them as it names any field: a key no field, alias or relation path claims is handed to `make(key)`, which returns the field for it (named `key`) or `None` to decline it.

```python
def kv(key: str) -> CustomField[Line] | None:
    return CustomField(key, lambda line, value: line.fields.get(key) == value, empty=lambda line: key not in line.fields)

SCHEMA = Schema([TextField("text", lambda r: r.text), NumberField("level", ...)], bare="text", dynamic=kv)

parse("status:500,502 http.status:503 -userId:7", SCHEMA)
```

- A key is taken as typed, case and all, dots included: data keys are not the schema's lowercase names, so `userId` and `userid` are two keys, and `http.status` (when `http` is no relation) is one key, not a path.
- Declared names always win: `level:3` is the declared field in any case (`Level:3` too), and `parent.level:3` a declared path, never the data's own `level` key. An app that also wants that key offers an explicit field for it (pm's log search keeps `kv:level=warn`).
- `make` is asked once per key; its answer, `None` included, is kept for the 4096 most recently used keys (`DYNAMIC_KEYS`), so a long-lived bar does not grow without bound.
- A key `make` declines, or one that cannot be a key (`[A-Za-z0-9_][A-Za-z0-9_.-]*`), reads as text with an `unknown-field` diagnostic, as without `dynamic`.
- The data's keys complete after the declared names: pass them as `Vocabulary(keys=(VocabEntry("status", uses), ...))`. Values complete through the field `make` returns, as for any field.

## Without a terminal

Everything above is pure and usable on its own, with no UI and no Textual import: for a CLI, shell completion, a web backend or tests.

```python
from textual_catsearch import parse, render, suggest

query = parse('by:"le guin" -is:read', SCHEMA)
query.filter(BOOKS)  # the rows it keeps
render(query.expr, SCHEMA)  # 'author:"le guin" -is:read'
suggest("by:le", 5, SCHEMA, vocab)  # completions for the token under the caret
```

`render` is the inverse of `parse` (`parse(render(e)) == e`, checked by property tests), so queries can be edited as trees and written back out.

For rows in a database, `to_sql(query.expr, SCHEMA, columns)` turns what it can of a query into a WHERE clause with bound values, one that never loses a row the query keeps and says when it keeps only those; see [Queries in SQL](docs/guide/sql.md).

<!-- docs:guide:end -->

## Widgets

The Textual widgets are `SearchBar` (a completing input plus a candidate strip, posting `SearchBar.Changed` with the parsed query), `CompletingInput` (the input on its own, for form fields), `TextInput` and `Cycle`. They are documented in the [Textual UI guide](docs/ui/textual.md).

## On the web

The same language is available to JavaScript as a dependency-free TypeScript package in [`js/`](js/README.md): the same schemas, parsing, matching, rendering and completion, about 13 kB gzipped, with no Python and no Pyodide. It is held to the same answers as this package by a shared spec ([`spec/`](spec/README.md)): golden fixtures generated from the Python package, and a differential test that asks both implementations every case Hypothesis generates. It also ships a Discord-style search bar for the browser, `catsearch/ui`, for the keyboard and for touch; [`js/examples/search-bar`](js/examples/search-bar) is a page built on it. `catsearch/svelte` and `catsearch/react` wrap it as components ([Svelte and React](docs/ui/frameworks.md)).

## Development

```sh
poetry install
poetry run pytest           # includes the conformance and differential tests (needs node)
poetry run pyright
poetry run ruff check . && poetry run ruff format --check .
poetry run radon cc -s -n C src   # nothing should print

pnpm -C js install && pnpm -C js lint && pnpm -C js test
```

`scripts/checks.sh` (or `just check`) runs all of it, as the pre-push hook does; `just --list` shows the other tasks. When a change alters what the language answers, regenerate the spec from `tests/` with `poetry run python -m conformance.generate`.
