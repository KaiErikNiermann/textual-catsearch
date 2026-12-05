/** Highlighting: where in a row's text the query's words were found. */

import type { Schema } from "./schema.ts";
import { fold } from "./text.ts";
import type { Expr } from "./tree.ts";

/**
 * The spans of `text` that the query's text clauses on `field` match, to mark in a result.
 *
 * `text` is one of the field's values for a row, as the app shows it: a title, a name. The words
 * searched for are the values of the clauses that ask for something to be *there*: not under a
 * `-` or inside an excluded group, and not reached through a relation, which asks about another
 * row. Every word of an `OR` counts, since only the ones present are found. Found as the filter
 * finds them: folded, so `out` marks the `Out` of *Outer Wilds* and `cafe` the `Café`, and a
 * span covers whole characters of `text`, a letter's accents included.
 *
 * Spans are `[start, end)` UTF-16 offsets into `text`, sorted, overlaps merged. Text fields only:
 * an enum, number or flag clause matches a whole value, which the app knows how to mark.
 *
 * @group Parsing and matching
 */
export function highlights<Row>(expr: Expr, schema: Schema<Row>, field: string, text: string): (readonly [number, number])[] {
  const spec = schema.field(field);
  if (spec?.kind !== "text") return [];
  const needles = new Set(wanted(expr, spec.name, true).map((v) => fold(v)).filter((n) => n !== ""));
  if (needles.size === 0) return [];
  const { folded, owner, ends } = foldedOf(text);
  const found: [number, number][] = [];
  for (const needle of needles) {
    for (let at = folded.indexOf(needle); at !== -1; at = folded.indexOf(needle, at + 1)) {
      const first = owner[at] ?? 0;
      const last = owner[at + needle.length - 1] ?? first;
      found.push([first, ends.get(last) ?? text.length]);
    }
  }
  return merged(found);
}

/** The values the expression asks to find in `field`, where finding them counts for it. */
function wanted(expr: Expr, field: string, positive: boolean): string[] {
  // An excluded group flips what counts as found inside it; two exclusions cancel.
  let inner = expr;
  let found = positive;
  while (inner.kind === "not") {
    inner = inner.inner;
    found = !found;
  }
  if (inner.kind === "term") return found !== inner.negated && inner.field === field && inner.via.length === 0 ? [...inner.values] : [];
  return inner.parts.flatMap((p) => wanted(p, field, found));
}

/**
 * `text` folded a character at a time; for each folded unit, the offset of the character of
 * `text` it came from; and for each character, where it ends, past what folds away after it
 * (its accents), so a span never stops between a letter and its marks.
 */
function foldedOf(text: string): { folded: string; owner: number[]; ends: Map<number, number> } {
  const chars: { at: number; ch: string; piece: string }[] = [];
  let at = 0;
  for (const ch of text) {
    chars.push({ at, ch, piece: fold(ch) });
    at += ch.length;
  }
  const owner = chars.flatMap((c) => Array.from({ length: c.piece.length }, () => c.at));
  // A character ends where the next one that folds to something starts: what lies between
  // folds away (its accents, an invisible joiner) and goes with it.
  const ends = new Map<number, number>();
  let next = text.length;
  for (const c of chars.toReversed()) {
    if (c.piece === "") continue;
    ends.set(c.at, next);
    next = c.at;
  }
  return { folded: chars.map((c) => c.piece).join(""), owner, ends };
}

function merged(spans: [number, number][]): (readonly [number, number])[] {
  const out: [number, number][] = [];
  const sorted = spans.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [start, end] of sorted) {
    const last = out.at(-1);
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}
