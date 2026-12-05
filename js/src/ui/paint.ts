/**
 * What the search bar draws, worked out from the text alone: no DOM, so it runs (and is tested)
 * anywhere. The bar turns the pieces into elements; a framework wrapper can do the same.
 */

import { QUOTE, activeSpan, lex, separated } from "../lexer.ts";
import { parse } from "../parser.ts";
import { Fault } from "../query.ts";
import type { Diagnostic } from "../query.ts";
import { unquoted } from "../schema.ts";
import type { Schema } from "../schema.ts";
import { lstrip, rstrip, strip, stripChars } from "../unicode.ts";

/**
 * One part of a term's value: a value, or the comma (and any space) between two.
 *
 * @group Drawing
 */
export interface ValuePart {
  readonly kind: "value" | "separator";
  readonly text: string;
}

/**
 * One run of the text, `[start, end)` in UTF-16 code units, in order and covering all of it.
 *
 * - `term`: a key with its value attached (`kind:movie`, `genre:drama, comedy`), drawn as one
 *   chip as Discord draws `from: user`; `sign` is the length of a `-` or `!` written right
 *   before it (`-genre:drama` is one chip, drawn as excluded), `key` where its key part ends,
 *   counted from the start of `text` and so including the sign, `values` the value
 *   cut at its commas.
 * - `key`: a field key whose value is still being typed, or that the parser found fault with.
 * - `free`: words searched as text, including a key the schema does not know (`nope:x`).
 * - `connective`: `OR` or `|`. `group`: a bracket that opens or closes a group. `sign`: the `-`
 *   or `!` negating what follows.
 * - `plain`: the rest: whitespace, and a value still being typed after its key.
 *
 * `marked` is true where a diagnostic worth showing covers the piece (see {@link settled});
 * pieces are cut at the edges of those spans, so a mark never covers more than it should.
 *
 * @group Drawing
 */
export type Piece =
  | {
      readonly kind: "plain" | "free" | "key" | "connective" | "group" | "sign";
      readonly text: string;
      readonly start: number;
      readonly end: number;
      readonly marked: boolean;
    }
  | {
      readonly kind: "term";
      readonly text: string;
      readonly start: number;
      readonly end: number;
      readonly marked: false;
      readonly sign: number;
      readonly key: number;
      readonly values: readonly ValuePart[];
    };

/**
 * Options of `paint`.
 *
 * @group Drawing
 */
export interface PaintOptions {
  /** The parse's diagnostics (`parse(text, schema).diagnostics`), to save a second parse. */
  readonly diagnostics?: readonly Diagnostic[];
  /**
   * The caret while someone is typing, or `null` when nobody is (the bar is not focused, or a
   * completion was just taken). The clause at the caret is still open, so it is not attached.
   */
  readonly editing?: number | null;
  /** Spans to mark, usually {@link settled} diagnostics. */
  readonly marks?: readonly (readonly [number, number])[];
}

/** Faults every quote or group has until it is closed: not worth marking while still at the end. */
const OPEN_WHILE_TYPING: ReadonlySet<Fault> = new Set([Fault.UNCLOSED_QUOTE, Fault.UNCLOSED_GROUP]);

/**
 * The diagnostics that are not just the text still being typed, as the Textual `SearchBar` marks.
 *
 * `kind:` is an empty value for exactly as long as the caret sits after its colon, and every `(`
 * is unclosed until its `)` is typed. Marking those would flash a warning on every keystroke, so
 * a span ending at the caret, and an open quote or group while the caret is at the end, are left
 * out. `typed` is the text's length; when nobody is typing, pass a caret past it (`typed + 1`).
 * With `text`, a list's empty last item is still being typed too while only spaces lie between it
 * and a caret at the end: `genre:a, ` is waiting for its next value. An empty item further in
 * (`genre:a,,b`) is a slip, and is marked.
 *
 * @group Drawing
 */
export function settled(diagnostics: readonly Diagnostic[], caret: number, typed: number, text?: string): Diagnostic[] {
  const waiting = (d: Diagnostic): boolean =>
    d.fault === Fault.EMPTY_ITEM &&
    text !== undefined &&
    caret === typed &&
    strip(text.slice(d.end, caret)) === "" &&
    /[,+]$/u.test(rstrip(text.slice(d.start, d.end)));
  return diagnostics.filter((d) => d.end <= typed && d.end !== caret && !(caret === typed && OPEN_WHILE_TYPING.has(d.fault)) && !waiting(d));
}

/**
 * What has been typed of the value at the end of `token`, without quotes or padding: the text
 * after its last unquoted `:`, then after its last unquoted `,` or `+`. Empty for `format:`,
 * `genre:drama,` and `genre:drama, `, so the bar previews nothing there.
 *
 * @group Drawing
 */
export function typedValue(token: string): string {
  const afterKey = token.slice(separated(token, ":").at(-1)?.[0] ?? 0);
  const segment = afterKey.slice(separated(afterKey, ",+").at(-1)?.[0] ?? 0);
  return stripChars(strip(segment), QUOTE);
}

const CONNECTIVES = new Set(["OR", "|"]);

/** Where a key ends in a token's text: after the first unquoted `:`, or -1 for a bare word. */
function keyEnd(raw: string): number {
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charAt(i);
    if (ch === QUOTE) quoted = !quoted;
    else if (ch === ":" && !quoted) return i + 1;
  }
  return -1;
}

/**
 * The separators of the field `key` names (`kind:`, `sequel-of.year:`), or `null` when the schema
 * reads it as text. An unknown key reads as text and says so; the bare field's own key (`title:`)
 * is a key. `+` separates unless the field spells its values with it (a regex field).
 */
function separatorsOf<Row>(key: string, schema: Schema<Row>): string | null {
  const query = parse(`${key}x`, schema);
  const [term] = query.terms;
  if (term === undefined || query.terms.length > 1 || query.diagnostics.some((d) => d.fault === Fault.UNKNOWN_FIELD)) return null;
  const spec = schema.field(term.field);
  return spec !== undefined && unquoted(spec).includes("+") ? "," : ",+";
}

/** A term's value cut at its unquoted separators (`,`, and `+` unless the field claims it),
 * each separator keeping the space after it. */
function valueParts(value: string, seps: string): ValuePart[] {
  const parts: ValuePart[] = [];
  let at = 0;
  for (const [a, b] of separated(value, seps)) {
    if (a > at) parts.push({ kind: "separator", text: value.slice(at, a) });
    // Padding on either side of a value belongs to the separator beside it: `a + b` is the
    // values `a` and `b` and the separator ` + `.
    const segment = value.slice(a, b);
    const left = segment.length - lstrip(segment).length;
    const right = left === segment.length ? 0 : segment.length - rstrip(segment).length;
    if (left > 0) parts.push({ kind: "separator", text: segment.slice(0, left) });
    if (left < segment.length) parts.push({ kind: "value", text: segment.slice(left, segment.length - right) });
    if (right > 0) parts.push({ kind: "separator", text: segment.slice(segment.length - right) });
    at = b;
  }
  // Separators between neighbours merge, so ` + ` is one part.
  return parts.reduce<ValuePart[]>((out, part) => {
    const last = out.at(-1);
    if (last?.kind === "separator" && part.kind === "separator") out[out.length - 1] = { kind: "separator", text: last.text + part.text };
    else out.push(part);
    return out;
  }, []);
}

/** Cut pieces at the edges of `marks` and flag what they cover. Terms are never marked. */
function marked(pieces: readonly Piece[], marks: readonly (readonly [number, number])[]): Piece[] {
  if (marks.length === 0) return [...pieces];
  const edges = marks.flatMap(([a, b]) => [a, b]);
  const covered = (a: number, b: number): boolean => marks.some(([s, e]) => s < b && a < e);
  return pieces.flatMap((piece): Piece[] => {
    if (piece.kind === "term") return [piece];
    const cuts = [piece.start, ...edges.filter((x) => x > piece.start && x < piece.end).toSorted((x, y) => x - y), piece.end];
    return cuts.slice(1).map((end, i) => {
      const start = cuts[i] ?? piece.start;
      return { kind: piece.kind, text: piece.text.slice(start - piece.start, end - piece.start), start, end, marked: covered(start, end) };
    });
  });
}

/** Walks the tokens, keeping the open-group depth that decides which `)` close a group. */
class Painter<Row> {
  readonly #text: string;
  readonly #schema: Schema<Row>;
  readonly #faults: readonly Diagnostic[];
  readonly #open: number;
  readonly #out: Piece[] = [];
  #at = 0;
  #depth = 0;

  constructor(text: string, schema: Schema<Row>, faults: readonly Diagnostic[], editing: number | null) {
    this.#text = text;
    this.#schema = schema;
    this.#faults = faults;
    this.#open = editing === null ? -1 : activeSpan(text, editing)[0];
  }

  #push(kind: Exclude<Piece["kind"], "term">, to: number): void {
    if (to > this.#at) this.#out.push({ kind, text: this.#text.slice(this.#at, to), start: this.#at, end: to, marked: false });
    this.#at = Math.max(this.#at, to);
  }

  /** The token's leading `(`, `-` and `!`, one piece each; returns where its body starts. */
  #leads(start: number, end: number): number {
    let i = start;
    while (i < end && "(-!".includes(this.#text.charAt(i))) {
      const ch = this.#text.charAt(i);
      if (ch === "(") this.#depth++;
      this.#push(ch === "(" ? "group" : "sign", i + 1);
      i++;
    }
    return i;
  }

  /** Where the token's value ends: before the trailing `)` that close open groups. */
  #closers(body: number, end: number): number {
    const raw = this.#text.slice(body, end);
    if ((raw.split(QUOTE).length - 1) % 2) return end; // inside an open quote, a bracket is a character
    let n = 0;
    while (n < raw.length && raw.charAt(raw.length - 1 - n) === ")") n++;
    const closing = Math.min(n, this.#depth);
    this.#depth -= closing;
    return end - closing;
  }

  /** A value attaches when there is one, nothing is wrong with the clause, and it is not open. */
  #attaches(start: number, end: number, valueStart: number, valueEnd: number): boolean {
    const faulty = this.#faults.some((d) => d.start < end && start < d.end);
    return valueEnd > valueStart && !faulty && this.#open !== start;
  }

  token(start: number, end: number): void {
    this.#push("plain", start);
    const raw = this.#text.slice(start, end);
    if (CONNECTIVES.has(raw)) {
      this.#push("connective", end);
      return;
    }
    const body = this.#leads(start, end);
    const valueEnd = this.#closers(body, end);
    const keyAt = keyEnd(this.#text.slice(body, valueEnd));
    const seps = keyAt > 0 ? separatorsOf(this.#text.slice(body, body + keyAt), this.#schema) : null;
    const key = seps === null ? -1 : keyAt;
    if (key < 0) {
      this.#push("free", valueEnd);
    } else if (this.#attaches(start, end, body + key, valueEnd)) {
      // The signs right before the clause belong to its chip: `-genre:drama` is one thing, the
      // clause excluded. A sign before a bracket (`-(…)`) stays a sign of its own.
      let from = body;
      while (from > start && "-!".includes(this.#text.charAt(from - 1))) from--;
      while (this.#out.at(-1)?.kind === "sign" && (this.#out.at(-1)?.start ?? -1) >= from) this.#out.pop();
      const sign = body - from;
      const text = this.#text.slice(from, valueEnd);
      this.#out.push({ kind: "term", text, start: from, end: valueEnd, marked: false, sign, key: sign + key, values: valueParts(text.slice(sign + key), seps ?? ",") });
      this.#at = valueEnd;
    } else {
      this.#push("key", body + key);
      this.#push("plain", valueEnd);
    }
    this.#push("group", end);
  }

  finish(): Piece[] {
    this.#push("plain", this.#text.length);
    return this.#out;
  }
}

/**
 * The text cut into {@link Piece}s to draw.
 *
 * @group Drawing
 */
export function paint<Row>(text: string, schema: Schema<Row>, options: PaintOptions = {}): Piece[] {
  const painter = new Painter(text, schema, options.diagnostics ?? parse(text, schema).diagnostics, options.editing ?? null);
  for (const token of lex(text)) painter.token(token.start, token.end);
  return marked(painter.finish(), options.marks ?? []);
}
