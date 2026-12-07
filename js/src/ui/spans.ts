/**
 * What each painted piece is drawn as: plain text, or a span with its class names, or a term's
 * chip with spans inside. No DOM, so the search bar and any framework draw the same thing from it.
 */

import type { Piece } from "./paint.ts";
import type { Highlight, SearchBarClasses } from "./search-bar.ts";

/**
 * One thing to draw for a piece of the text, in order; their texts, joined, are the text.
 *
 * - `text`: a text node, drawn plain.
 * - `span`: a `<span>` with `className` around `text`.
 * - `chip`: a term's `<span>` with `className`, `data-excluded` when `excluded`, around `children`.
 *
 * @group Drawing
 */
export type Span =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "span"; readonly className: string; readonly text: string }
  | { readonly kind: "chip"; readonly className: string; readonly excluded: boolean; readonly children: readonly Span[] };

/**
 * What the bar draws unless told otherwise: everything but free text.
 *
 * @group Drawing
 */
export const HIGHLIGHT: Required<Highlight> = { keys: true, terms: true, connectives: true, grouping: true, freeText: false, diagnostics: true };

/** A span with `className` around `text`, or the bare text when there is no class to draw. */
function leaf(className: string, text: string): Span {
  return className === "" ? { kind: "text", text } : { kind: "span", className, text };
}

/**
 * The {@link Span}s that draw `pieces`, with `classes` (all of them: spread `DEFAULT_CLASSES`
 * under your own) and what `highlight` turns on (the rest as {@link HIGHLIGHT}). Empty pieces
 * draw nothing; a term with `terms` off draws as it would while typed: its sign, key and value.
 *
 * @group Drawing
 */
export function spans(pieces: readonly Piece[], classes: SearchBarClasses, highlight: Highlight = {}): Span[] {
  const h = { ...HIGHLIGHT, ...highlight };
  const classOf = (kind: Exclude<Piece["kind"], "term">, marked: boolean): string => {
    const on = { plain: false, key: h.keys, free: h.freeText, connective: h.connectives, group: h.grouping, sign: h.grouping }[kind];
    const own = { plain: "", key: classes.key, free: classes.free, connective: classes.connective, group: classes.group, sign: classes.sign }[kind];
    return [on ? own : "", marked ? classes.mark : ""].filter((name) => name !== "").join(" ");
  };
  return pieces.flatMap((piece): Span[] => {
    if (piece.text === "") return [];
    if (piece.kind !== "term") return [leaf(classOf(piece.kind, piece.marked), piece.text)];
    const sign = piece.text.slice(0, piece.sign);
    const key = piece.text.slice(piece.sign, piece.key);
    if (!h.terms) {
      const drawn = [leaf(classOf("sign", false), sign), leaf(classOf("key", false), key), leaf("", piece.text.slice(piece.key))];
      return drawn.filter((span) => span.kind === "chip" || span.text !== "");
    }
    const children: Span[] = [
      ...(sign === "" ? [] : [leaf(classes.termSign, sign)]),
      leaf(classes.termKey, key),
      ...piece.values.map((part) => leaf(part.kind === "value" ? classes.value : classes.separator, part.text)),
    ];
    return [{ kind: "chip", className: classes.term, excluded: sign !== "", children }];
  });
}
