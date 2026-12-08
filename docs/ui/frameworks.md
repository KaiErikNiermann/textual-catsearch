# Svelte and React

`catsearch/svelte` and `catsearch/react` wrap the [web search bar](web.md) as components, with the same two parts in each:

- `SearchBar`: `catsearch/ui`'s bar, built into a `<div>` when the component mounts, kept in step with its props, and destroyed when it unmounts. Its text is two-way: `bind:value` in Svelte, `value` and `onChange` in React.
- `QueryPieces`: a query drawn as the bar draws it when nobody is typing (terms as chips, slips marked), as plain elements with the bar's class names, so the same stylesheet draws it. For a saved search, a history entry or the query a link holds. It renders on the server too.

Svelte 5 and React 18 or later are optional peer dependencies: install the one you use. Both wrappers are thin; the bar, its keyboard and touch handling and its look are `catsearch/ui`'s, described on the [web page](web.md).

## Svelte

```text
<script lang="ts">
  import { QueryPieces, SearchBar } from "catsearch/svelte";
  import "catsearch/ui/style.css";

  let text = $state("");
  let shown = $state(books);
  const vocabulary = schema.vocabulary(books);
</script>

<SearchBar {schema} {vocabulary} bind:value={text} onQuery={(query) => (shown = query.filter(books))} />

{#each saved as query (query)}
  <button type="button" onclick={() => (text = query)}><QueryPieces text={query} {schema} /></button>
{/each}
```

## React

```tsx
import { QueryPieces, SearchBar } from "catsearch/react";
import "catsearch/ui/style.css";

function Books(): ReactElement {
  const vocabulary = useMemo(() => schema.vocabulary(books), []);
  const [text, setText] = useState("");
  const [shown, setShown] = useState(books);
  return (
    <>
      <SearchBar schema={schema} vocabulary={vocabulary} value={text} onChange={setText} onQuery={(query) => setShown(query.filter(books))} />
      {saved.map((query) => (
        <button key={query} type="button" onClick={() => setText(query)}>
          <QueryPieces text={query} schema={schema} />
        </button>
      ))}
    </>
  );
}
```

## Props

`SearchBar` takes the bar's [options](web.md) as props, `schema` the only one required, plus:

| Prop | |
| --- | --- |
| `value` | The text. Applied whenever it changes; leave it out for a bar that keeps its own. |
| `onChange` | Hears every change of the text: typed, a completion taken, a correction taken. |
| `onBar` | Hears the bar when it is built, and `null` when it goes, for what props do not cover: `focus()`, `pin()`, `query`. |

How a change of props reaches the bar:

- `vocabulary` and `rows` are swapped in when they change, compared by identity, so keep them stable (`useMemo` in React, a `const` or `$derived` in Svelte).
- Any other option changing (`ghost`, `completions`, `highlight`, `classes` …) builds the bar again around the same text.
- `value` is applied only when it changes. A parent that has not caught up yet with what was typed does not undo it, and the bar does not report back a value it was given, so `bind:value` and `value` with `onChange` never loop.

`QueryPieces` takes `text`, `schema`, and optionally `classes` and `highlight` as the bar does, and `className` for the `<span>` around the pieces (`cs-pieces` by default, which `style.css` gives the bar's font and colours). Diagnostics are marked unless `highlight` turns them off.

## What was checked

| What | How | Checked |
| --- | --- | --- |
| both `QueryPieces` | rendered on the server (`react-dom/server`, `svelte/server`) for queries fast-check drew from the spec's sources, under the three spec schemas with random class names and highlights, and read back by an HTML parser (parse5) | the text is the query's, and the elements and class names are the pieces `paint()` gives |
| `SearchBar` | an example page per framework driven by Playwright in Chromium, Firefox and a Chromium phone, ten times over | typing filters; the page's text and the bar's follow each other; an option change rebuilds the bar around its text; unmounting removes the bar's nodes, its event listeners and its observer (counted by patching `addEventListener` and `MutationObserver`) |

Safari was not checked here.
