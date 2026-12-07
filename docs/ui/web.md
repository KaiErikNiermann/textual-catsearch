# Web search bar

`catsearch/ui` is a search bar for the browser, built on the [query language](../guide/usage.md) in `catsearch`. It draws what you type as it types (a known key as a code chip, a finished `key:value` as one chip, `OR` and brackets apart from the terms), offers completions in a dropdown or in a one-line strip under the bar, can preview the leading completion the way the [Textual bar](textual.md) does, and names what the parser noticed. Every feature has a switch and a default, and every look is a CSS custom property. Try the switches in the [demo](../demo.md), under Features.

It has no dependencies beyond `catsearch` itself and no framework; it needs a browser (a DOM), so it is a separate entry point and the language in `catsearch` stays usable anywhere. For Svelte and React it comes as a component: see [Svelte and React](frameworks.md).

## A search bar over a list

```ts
import { Schema, enumField, flagField, numberField, textField } from "catsearch";
import { SearchBar } from "catsearch/ui";
import "catsearch/ui/style.css";

const schema = new Schema<Book>(
  [
    textField({ name: "title", get: (b) => b.title, complete: false }),
    textField({ name: "author", get: (b) => b.author, aliases: ["by"] }),
    enumField({ name: "format", get: (b) => b.format, choices: ["hardcover", "paperback", "ebook"] }),
    numberField({ name: "year", get: (b) => b.year }),
    flagField({ name: "is", flags: { read: (b) => b.read, unread: (b) => !b.read } }),
  ],
  { bare: "title" },
);

const bar = new SearchBar(document.querySelector<HTMLElement>("#search")!, {
  schema,
  vocabulary: schema.vocabulary(books),
  placeholder: "Search, or type a field…",
  onQuery: (query) => render(query.filter(books)),
});
```

The bar builds its own elements inside the host you give it (`<div id="search"></div>`) and calls `onQuery` once with the starting text, then each time what the bar means changes. Without a bundler that understands CSS imports, link `node_modules/catsearch/dist/ui/style.css` instead.

## Options

Only `schema` is required.

| Option | Default | Meaning |
| --- | --- | --- |
| `schema` | required | the `Schema` queries are parsed and completed against |
| `vocabulary` | empty | the values on offer after `field:`, usually `schema.vocabulary(rows)` |
| `value` | `""` | the starting text |
| `placeholder` | none | shown while the bar is empty |
| `label` | `"Search"` | the bar's accessible name |
| `fields` | all | which field names are offered; values are unaffected |
| `limit` | `8` | how many completions are offered |
| `completions` | `"dropdown"` | `"dropdown"`, `"strip"` or `"none"`, see [Completions](#completions) |
| `ghost` | `false` | preview the highlighted value as a dim tail, see [Preview](#preview) |
| `implicitAccept` | `true` | with `ghost`, a space at the end or leaving the bar takes the preview |
| `highlight` | see below | what is drawn in the text |
| `notices` | `true` | the line under the bar naming what the parser noticed |
| `corrections` | `true` | "Did you mean …?" on that line, see [Did you mean](#did-you-mean) |
| `rows` | none | the rows the query searches, to check the offer against; settable as `bar.rows` (`null` to stop), see [Did you mean](#did-you-mean) |
| `classes` | the `cs-*` names | replace any class name the bar uses, see [Styling](#styling) |
| `onQuery` | none | `(query, source) => void`: what the bar means changed |
| `onSubmit` | none | `(query, source) => void`: Enter, when it took no completion |

`highlight` takes any of these switches; the rest keep their defaults.

| Switch | Default | Draws |
| --- | --- | --- |
| `keys` | on | a known key (`kind:`) as a code chip while its value is typed |
| `terms` | on | a key and its finished value as one chip: `kind:movie`, and a whole list, `genre:drama, comedy` or `genre:drama+comedy`, with its values and separators apart inside it |
| `connectives` | on | `OR` and `\|` |
| `grouping` | on | group brackets, and the `-` or `!` that negates a group; a sign right before a clause is drawn inside that clause's chip, which is tinted and dashed as excluded |
| `freeText` | off | the words searched as text, including a key the schema does not know (`nope:x`) |
| `diagnostics` | on | a wavy underline under what the parser found fault with |

A clause attaches into one chip when its value is not empty, the parser found nothing wrong with it, and the caret is not in it: type a space, take a completion, or leave the bar. A clause the parser rejects (`year:abc`) keeps its key chip and its value as text, so the chip never claims a filter that is not applied.

## Completions

`"dropdown"` lists the completions under the bar, with their detail (`field`, `genre · 9`) at the right. `"strip"` puts them on the line under the bar, side by side, as the Textual bar's hint line has them: the highlighted one is filled, a `2/8` counter says where Tab stands, and the strip scrolls sideways to keep the highlighted one in view. `"none"` offers nothing, which still leaves the [preview](#preview) if `ghost` is on.

| Key | Dropdown | Strip |
| --- | --- | --- |
| Tab | takes the highlighted completion; Tab again walks to the next, in place | the same |
| Shift+Tab | walks back | the same |
| Up, Down | move the highlight | move the caret, as in any text field |
| Enter | takes the highlighted completion; with nothing on offer, submits | submits |
| Escape | closes the list | clears the strip |

During a Tab walk, Enter keeps what is filled in and Escape closes the list; any other key ends the walk and then acts. A sole completion has nowhere to walk, so the next Tab moves on to what follows it: `gen`, Tab, `genre:`, Tab, its first value. With nothing on offer, Tab moves focus as usual. On a touch screen, tapping a completion takes it and keeps the keyboard up.

After a value in a list, the next value is offered without the ones already in the list: after `genre:drama, ` or `genre:drama+` the genres are offered, less `drama`.

## Preview

With `ghost: true`, the highlighted completion is shown after the caret as a dim tail when it only extends what was typed at the end: `is:wa` shows `is:wa` and a dim `tched`. `onQuery` then sees the query with the tail (`is:watched`), so the results already show what Tab, a space or leaving the bar would keep. The tail is drawn by CSS from an attribute, so it is never part of `bar.text`, cannot be selected, and the caret cannot land in it.

Nothing is previewed for an empty value (`format:`, `genre:drama, `), where the first completion would be a value nobody asked for, nor for a completion that rewrites what was typed (a quoted name, a different case). With `implicitAccept: false`, a space and leaving the bar keep what was typed; Tab still takes the completion.

## Notices

The line under the bar names the diagnostic under the caret, else every distinct one, as `query.notice` words them (`nope: not a field — searched as text`). It and the underline leave out what is still being typed: a span that ends at the caret, an open quote or bracket while the caret is at the end, and a list waiting for its next value (`genre:a, ` with the caret after the space). An empty item further in (`genre:a,,b`) is a slip, and is marked. In strip mode the strip takes the line while it has completions. `bar.diagnostics` gives what is marked.

## Did you mean

With `corrections` on, the line under the bar offers the query with its slips fixed, from `correct` in `catsearch`, and marks what would change: `gnere:dramma` offers `genre:drama`. It fixes a key or a value one or two keystrokes from one the schema takes (values from what completion offers for the field, so a value that matches nothing on offer is the signal; in a relation path each segment is matched against what fits there, so `sequal-of.yera:` offers `sequel-of.year:`), and each reported slip with an obvious fix: an unquoted reserved character, an empty item, a partly quoted value, an `OR` with a quote typed against it (`OR"dune"` offers `OR "dune"`), `none+x`, an open quote or bracket, a stray `)`, a dangling `OR`. A `,` and `+` mixed in one list gets no offer, since which grouping was meant is a guess. Click or tap it to take it, or press Tab when nothing is typed at the caret (where the completions would only be every field name) or nothing is on offer; once something is typed, Tab completes it as before. In the strip, the offer takes the line before every field name, as on the Textual hint line. While you type, the clause under the caret, and an open quote, bracket, `OR` or list just before the caret, are left alone until they are done. The offer takes the notice's place on the line, and the notice becomes its tooltip. The dropdown hangs right under the field while that line is empty, and below the line while it says something, so it never covers a notice or an offer. Give the bar `rows`, the rows the query searches, and the offer is checked against them as a search engine checks its own suggestion: of near misses equally close, the one whose query keeps more rows is offered (`genre:crime tag:crama` offers `tag:crime`, not the more used `tag:drama`, when no crime row is also drama), and a value whose query would keep no rows is not offered at all; a key still is, since its value may be what is wrong, and so is every fix of a reported slip. Each candidate costs one parse and filter: with three slips, `correct` took 5.1 ms over 10,000 rows and 0.6 ms over 1,000, against 0.1 ms without rows (tinybench, `just bench`, Node 26 on a Ryzen 9 9900X3D), so give it the rows on screen, not a whole database.

## Marking results

`Query.highlights(field, text)` says where in a result the query's words were found, so `out` can mark the **Out** of *Outer Wilds*. `text` is one of the field's values for a row, as you show it; the spans are what the query's text clauses on that field match, found the way the filter finds them (`cafe` marks `Café`, `ss` marks `ß`), and only from clauses that ask for something to be there: `-out` marks nothing. `highlighted(text, spans)` from `catsearch/ui` turns them into nodes, each find in a `<mark class="cs-match">`:

```ts
import { highlighted } from "catsearch/ui";

onQuery: (query) => {
  list.replaceChildren(
    ...query.filter(books).map((b) => {
      const row = document.createElement("li");
      row.append(...highlighted(b.title, query.highlights("title", b.title)));
      return row;
    }),
  );
},
```

Only text fields are marked: an enum, number or flag clause matches a whole value, which you know how to show. The mark's look is `--cs-match`, `--cs-match-ink` and `--cs-match-radius` (in `style.css`, or `match.css` alone); the demo's results mark the title and genres, with a switch under Features.

## Category tabs

A tab bar over the results (All, Read, Unread) is an edit to the query, so pressing a tab shows its syntax in the bar.

```ts
for (const tab of tabs) {
  tab.addEventListener("click", () => {
    if (tab.dataset.value === undefined) bar.unpin("is", ["read", "unread"]);
    else bar.pin("is", tab.dataset.value, ["read", "unread"]);
  });
}

// Which tab is lit: the value the query pins `is` to, if any.
const lit = bar.pinned("is", ["read", "unread"]);
```

`pin(field, value, among?)` replaces the clause on `field` and keeps every other clause; `among` limits which values count as tabs, so pinning `is:read` over `is:unread is:starred` keeps the star.

## Members

| Member | Meaning |
| --- | --- |
| `text` | the text as typed, without the preview |
| `source` | the text plus the preview shown: what results should show |
| `query` | `source`, parsed |
| `diagnostics` | what the bar marks |
| `options` | the completions on offer, or being walked by Tab |
| `vocabulary` | the values on offer; assigning swaps them and starts the offer over |
| `set(text, caret?)` | replace the whole text, as a link or a saved search would |
| `pin`, `unpin`, `pinned` | [category tabs](#category-tabs) |
| `focus()` | focus the bar |
| `destroy()` | remove the bar's listeners and what it built in the host |
| `host`, `editor` | the host element, and the text field in it (a one-line `contenteditable` with the `combobox` role) |

Rebuild the vocabulary when the rows change: `bar.vocabulary = schema.vocabulary(rows)`.

## Styling

`catsearch/ui/style.css` puts everything in the `catsearch` cascade layer, so any rule of the page that is not in a layer wins over it without `!important`. A page that orders its own layers names `catsearch` where it belongs: `@layer base, catsearch, components;`.

Every value comes from a `--cs-*` custom property, set on the bar or on any ancestor (`:root` included). Colours default to `light-dark()` pairs, so the page's `color-scheme` picks light or dark.

```css
:root {
  --cs-font: "Inter", system-ui, sans-serif;
  --cs-chip: light-dark(#fdeccf, #4a3510);
  --cs-chip-ink: light-dark(#7a4300, #ffd38a);
  --cs-radius: 0.375rem;
}
```

To style the bar entirely yourself (Tailwind classes, say), leave the stylesheet out and pass `classes`: any of `root`, `field`, `editor`, `dropdown`, `option`, `optionLabel`, `optionDetail`, `chin`, `strip`, `counter`, `notice`, `key`, `term`, `termKey`, `termSign`, `value`, `separator`, `connective`, `group`, `sign`, `free`, `mark`, `ghost`, `correction`, `correctionText`, `correctionChange`. `DEFAULT_CLASSES` has the defaults. State is in attributes the bar keeps anyway: `aria-selected="true"` on the highlighted option, `data-kind` (`field` or `value`) on each option, `data-completions` on the host, `data-ghost` on the preview, `data-excluded` on the chip of an excluded clause (`-genre:drama`).

| Property | Default |
| --- | --- |
| `--cs-font` | the page's font |
| `--cs-font-mono` | `ui-monospace, "SFMono-Regular", "IBM Plex Mono", "Fira Code", monospace` |
| `--cs-text`, `--cs-text-touch` | `0.9375rem`, `1rem` on a touch screen (so iOS does not zoom on focus) |
| `--cs-text-option`, `--cs-text-small` | `0.8125rem`, `0.75rem` |
| `--cs-mono-scale` | `0.9em` |
| `--cs-leading` | `1.2` |
| `--cs-weight-strong` | `600` |
| `--cs-field-height`, `--cs-field-height-touch` | `2.25rem`, `2.75rem` |
| `--cs-row`, `--cs-row-touch` | `1.75rem`, `2.75rem` |
| `--cs-chin-height` | `1.75rem` |
| `--cs-menu-max`, `--cs-menu-max-touch` | eight and a half rows |
| `--cs-space-1` … `--cs-space-4` | `0.125rem`, `0.25rem`, `0.5rem`, `0.75rem` |
| `--cs-chip-pad-block` | `0.375rem`: above and below a chip's text, where the engine trims text to its capitals (`text-box`); elsewhere a chip keeps `--cs-space-1` |
| `--cs-radius`, `--cs-radius-chip` | `0.5rem`, `0.25rem` |
| `--cs-border-width` | `1px` |
| `--cs-z-menu` | `1` |
| `--cs-duration` | `120ms` |
| `--cs-surface` | `light-dark(#f4f5f7, #141518)`: the field |
| `--cs-surface-raised` | `light-dark(#fff, #232428)`: the dropdown |
| `--cs-ink`, `--cs-ink-secondary` | `light-dark(#1d1f23, #e6e7ea)`, `light-dark(#5b606b, #a3a7b0)` |
| `--cs-line`, `--cs-focus` | `light-dark(#d9dce1, #3a3c42)`, `light-dark(#3b5bdb, #8ea2ff)` |
| `--cs-chip`, `--cs-chip-ink`, `--cs-term-line` | `light-dark(#e7eaf6, #2f3346)`, `light-dark(#28388a, #c5cffd)`, `light-dark(#c9d0ee, #474d6b)` |
| `--cs-excluded`, `--cs-excluded-line`, `--cs-excluded-ink` | `light-dark(#fbecee, #3a2429)`, `light-dark(#e3b4bb, #6e3d47)`, `light-dark(#a1262f, #ff9b9b)`: the chip of an excluded clause (`-genre:drama`), its dashed border and its sign |
| `--cs-connective`, `--cs-group` | `light-dark(#8a4b00, #ffb86b)`, `light-dark(#5b606b, #a3a7b0)` |
| `--cs-free`, `--cs-free-ink` | `light-dark(#eef6f1, #1f2c25)`, `light-dark(#1d4d33, #b8e3c8)` |
| `--cs-mark`, `--cs-notice` | `light-dark(#b45309, #f2c27a)`, `light-dark(#7a4b00, #f2c27a)` |
| `--cs-correction`, `--cs-correction-change` | `light-dark(#2847b8, #a9b8ff)`: the offered query; `light-dark(#fbe7b5, #4a3a17)`: behind each change |
| `--cs-match`, `--cs-match-ink`, `--cs-match-radius` | `light-dark(#fde7a6, #4d4016)`, `light-dark(#1d1f23, #f3f4f6)`, `0.125rem`: the mark `highlighted()` puts on a result's matched text, set on the mark or any ancestor |
| `--cs-hover`, `--cs-selected` | `light-dark(#eef0f4, #2b2d32)`, `light-dark(#e2e7fb, #333a5c)` |
| `--cs-shadow` | `0 0.5rem 1.5rem light-dark(#1d1f2329, #00000080)` |

## Drawing it yourself

The drawing is worked out without the DOM, so a framework component can render the same thing its own way. `paint(text, schema, { editing, marks })` returns the text as a list of pieces (`term`, `key`, `free`, `connective`, `group`, `sign`, `plain`), in order and covering every character. A `term` piece says how long its sign is (`sign`, 1 for `-genre:drama`) and where its key ends (`key`, counted from the start of its text); `settled(diagnostics, caret, typed)` is the rule for which diagnostics to mark; `typedValue(token)` is what has been typed of the value at the end of a token, empty when a preview should not show.
