# catsearch

[![npm](https://img.shields.io/npm/v/catsearch)](https://www.npmjs.com/package/catsearch)

Discord-style category search for the web. Declare the fields your rows have; get a query language over them, filtering, rendering back to text, and completion of field names and values.

```text
author:"le guin" year:1960..1980 -is:read
(format:ebook OR format:hardcover) genre:sci-fi
```

This is the TypeScript port of the Python package [`textual-catsearch`](https://github.com/KaiErikNiermann/textual-catsearch#readme), with the same language. No dependencies; 12.9 kB minified and gzipped for the whole API. It never throws on input: a half-typed query parses to the closest tree and says what it noticed.

## Quick start

```ts
import { Schema, enumField, flagField, numberField, parse, render, suggest, textField } from "catsearch";

interface Book {
  title: string;
  author: string;
  year: number;
  format: string;
  read: boolean;
}

const schema = new Schema<Book>(
  [
    textField({ name: "title", get: (b) => b.title, complete: false }),
    textField({ name: "author", get: (b) => b.author, aliases: ["by"] }),
    enumField({ name: "format", get: (b) => b.format, choices: ["hardcover", "paperback", "ebook"] }),
    numberField({ name: "year", get: (b) => b.year }),
    flagField({ name: "is", flags: { read: (b) => b.read, unread: (b) => !b.read } }),
  ],
  { bare: "title" }, // which field bare words search
);

const query = parse('by:"le guin" -is:read', schema);
query.filter(books); // the rows it keeps
query.notice; // what the parser noticed, for a status line ("" when nothing)
render(query.expr, schema); // 'author:"le guin" -is:read'
suggest("by:le", 5, schema, schema.vocabulary(books)); // completions for the token under the caret
```

The language, the field kinds (`textField`, `enumField`, `numberField`, `flagField`, `customField`), relations, dynamic fields and the tab transforms (`pinned`, `withTerm`, `without`) are the Python package's; its [README](https://github.com/KaiErikNiermann/textual-catsearch#readme) describes them. The names are camelCase here, and options are objects.

## How it differs from the Python package

- Offsets (`Diagnostic.start`, `Suggestion.start`, the `cursor` you pass to `suggest`) are UTF-16 code units, as the DOM counts them (`selectionStart`, `Range` offsets). Python counts code points.
- Integer bounds are doubles. `year:>9007199254740993` gives the same bound as in Python, but a row value that differs from it only past 2^53 can compare differently.
- Normalisation (NFKD and NFC in `fold`) is the browser's, so a character assigned after Python's Unicode version may fold differently. Case folding, combining marks, whitespace, letters and digits come from tables generated from Python's `unicodedata` and do not depend on the browser.

## Svelte and React: `catsearch/svelte`, `catsearch/react`

The search bar as a component, with its text two-way (`bind:value` in Svelte, `value` and `onChange` in React), and `QueryPieces`, which draws a query as the bar draws it, for a saved search or a history entry. Svelte 5 and React 18 or later are optional peer dependencies.

```ts
import { QueryPieces, SearchBar } from "catsearch/react";
import "catsearch/ui/style.css";

<SearchBar schema={schema} vocabulary={vocabulary} value={text} onChange={setText} onQuery={(q) => setShown(q.filter(books))} />
<QueryPieces text={saved} schema={schema} />
```

The props, how changing them reaches the bar, and the Svelte form are in [Svelte and React](https://github.com/KaiErikNiermann/textual-catsearch/blob/master/docs/ui/frameworks.md).

## Queries in SQL: `catsearch/sql`

For rows in a database, `toSql` turns what it can of a query into a WHERE clause with bound values, one that never loses a row the query keeps and says (`exact`) when it keeps only those; register `sqlFold` as the database's `catsearch_fold` function. It is its own entry point, so a page that only filters does not load it:

```ts
import { sqlFold, toSql } from "catsearch/sql";

db.function("catsearch_fold", { deterministic: true }, sqlFold); // node:sqlite
const where = toSql(query.expr, schema, { kind: "kind", year: "year" });
const found = db.prepare(`SELECT * FROM works WHERE ${where.sql}`).all(...where.params);
```

The column map, what each clause becomes and what was checked are in [Queries in SQL](https://github.com/KaiErikNiermann/textual-catsearch/blob/master/docs/guide/sql.md).

## A search bar: `catsearch/ui`

The package also ships a ready-made search bar for the browser, in its own entry point so the language stays usable without a DOM:

```ts
import { SearchBar } from "catsearch/ui";
import "catsearch/ui/style.css";

const bar = new SearchBar(document.querySelector<HTMLElement>("#search")!, {
  schema,
  vocabulary: schema.vocabulary(books),
  onQuery: (query) => render(query.filter(books)),
});
```

Known keys are drawn as code chips as you type, and a finished `key:value` (a whole comma list too) as one chip, as Discord draws `from: user`. Completions come in a dropdown or a one-line strip; Tab takes one and Tab again walks to the next, and a tap takes one on a phone. A preview of the leading completion, the parser's notices and the highlighting of `OR`, brackets and free text are each a switch, and every look is a `--cs-*` custom property in the `catsearch` cascade layer. The [guide](https://kaierikniermann.github.io/textual-catsearch/ui/web.html) has every option.

## The example

[`examples/search-bar`](examples/search-bar) is that bar over a media catalogue, with a panel to switch each feature; try it in the [docs](https://kaierikniermann.github.io/textual-catsearch/demo.html).

```sh
pnpm install
pnpm example          # dev server
pnpm e2e              # Playwright: Chromium, Firefox, WebKit, a Pixel and an iPhone
./scripts/e2e-webkit-docker.sh   # WebKit where its Linux build does not run (Arch)
```

## Checks

| command | what |
| --- | --- |
| `pnpm lint` | ESLint (strict type-checked, sonarjs, unicorn, security; CSS by `@eslint/css`) and stylelint |
| `pnpm typecheck` | `tsc` strict, with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes` |
| `pnpm test` | the shared spec's fixtures (`../spec`), fast-check properties, API tests; `FC_RUNS` sets the property budget |
| `pnpm bench` | tinybench: a keystroke over 10k rows (parse, filter, suggest) costs about 1.2 ms |
| `pnpm size` | fails above 15 kB gzipped |
| `pnpm e2e` | the example, end to end |

The differential test against the Python package lives on the Python side (`tests/test_differential.py`): it runs `test/harness/oracle.ts` with Node, which strips the types itself.
