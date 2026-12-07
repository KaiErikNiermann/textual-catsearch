# UI

[The query language](../guide/usage.md) is pure: it parses, matches, renders and completes, and draws nothing. The UI layers are premade parts built on it, so an app gets a working search bar without writing the input handling, the completion preview or the diagnostics display itself.

There is one UI layer per implementation. Each answers a query the way the language does, because each only calls into it.

| Layer | For | Page |
| --- | --- | --- |
| Textual widgets | terminal apps written with Textual, in the Python package | [Textual](textual.md) |
| Web search bar | the browser, as `catsearch/ui` in the TypeScript package | [Web](web.md) |
| Svelte and React components | the web search bar as a component, and a query drawn as it draws one, as `catsearch/svelte` and `catsearch/react` | [Svelte and React](frameworks.md) |

The two share their behaviour where it makes sense: Tab takes a completion and Tab again walks the others, a preview is only shown where it extends what was typed, and what is still being typed is not marked as a fault. The web bar adds what a browser has room for: chips in the text, and a choice of a dropdown or a strip for the completions. The [demo](../demo.md) shows the web bar with a panel to switch each feature.
