/**
 * `catsearch/ui`: a ready-made search bar for the browser, on top of the language in `catsearch`.
 *
 * ```ts
 * import { SearchBar } from "catsearch/ui";
 * import "catsearch/ui/style.css";
 *
 * new SearchBar(document.querySelector("#search")!, { schema, vocabulary, onQuery: (q) => show(q.filter(rows)) });
 * ```
 *
 * @module catsearch/ui
 */

export { DEFAULT_CLASSES, SearchBar } from "./search-bar.ts";
export type { CompletionsMode, Highlight, SearchBarClasses, SearchBarOptions } from "./search-bar.ts";
export { highlighted } from "./highlight.ts";
export { paint, settled, typedValue } from "./paint.ts";
export type { PaintOptions, Piece, ValuePart } from "./paint.ts";
export { HIGHLIGHT, spans } from "./spans.ts";
export type { Span } from "./spans.ts";
