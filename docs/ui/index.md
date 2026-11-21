# UI

[The query language](../guide/usage.md) is pure: it parses, matches, renders and completes, and draws nothing. The UI layers are premade parts built on it, so an app gets a working search bar without writing the input handling, the completion preview or the diagnostics display itself.

There is one UI layer per implementation. Each answers a query the way the language does, because each only calls into it.

| Layer | For | Page |
| --- | --- | --- |
| Textual widgets | terminal apps written with Textual, in the Python package | [Textual](textual.md) |

A web search bar for the TypeScript package is to come as a sibling page. Until then, the [demo](../demo.md) shows the one in the repository's `js/examples/search-bar`.

<!-- Pages in this section are listed in the toctree of docs/index.md, under the UI caption. -->
