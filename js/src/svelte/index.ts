/**
 * `catsearch/svelte`: the search bar as a Svelte 5 component, and a query drawn as the bar
 * draws it.
 *
 * ```text
 * <script>
 *   import { QueryPieces, SearchBar } from "catsearch/svelte";
 *   import "catsearch/ui/style.css";
 *   let text = $state("");
 * </script>
 *
 * <SearchBar {schema} {vocabulary} bind:value={text} onQuery={(q) => (shown = q.filter(rows))} />
 * <QueryPieces text={saved} {schema} />
 * ```
 *
 * `SearchBar` takes the bar's options as props; `vocabulary` and `rows` are swapped in when they
 * change, and any other option changing rebuilds the bar, keeping its text. `QueryPieces` draws
 * with the bar's class names, so the same stylesheet draws both.
 *
 * @module catsearch/svelte
 */

import QueryPiecesComponent from "./QueryPieces.svelte";
import SearchBarComponent from "./SearchBar.svelte";

/**
 * The search bar, built into a `<div>` on mount and destroyed on unmount; `bind:value` holds its
 * text. Its props are {@link SearchBarProps}.
 *
 * @group Components
 */
export const SearchBar: typeof SearchBarComponent = SearchBarComponent;

/**
 * A query drawn as the bar draws it when nobody is typing: terms as chips, its slips marked. For
 * a saved search, a history entry, or the query a link holds. Its props are
 * {@link QueryPiecesProps}.
 *
 * @group Components
 */
export const QueryPieces: typeof QueryPiecesComponent = QueryPiecesComponent;

export type { BarProps, PiecesOptions, QueryPiecesProps, SearchBarProps } from "../ui/frameworks.js";
