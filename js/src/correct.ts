/**
 * Corrections: the query with its slips fixed, for a bar's "did you mean". The TypeScript side
 * of `textual_catsearch.correct`, which says why each rule is what it is.
 *
 * Near-miss keys (`gnere:` → `genre:`) and values (`genre:horor` → `horror`) are swapped for the
 * nearest the schema takes; each reported slip with an obvious fix is fixed as the parser read
 * it. A `,` and `+` mixed in one list gets no correction. Offsets are UTF-16 code units.
 */

import { QUOTE, activeSpan, lex, separated } from "./lexer.ts";
import { normalizeQuotes, parse, stepped } from "./parser.ts";
import { Fault, NOTHING, OR_WORDS } from "./query.ts";
import { quote, valuesOf } from "./render.ts";
import { Vocabulary, unquoted } from "./schema.ts";
import type { Field, Schema, VocabEntry } from "./schema.ts";
import { fold } from "./text.ts";
import { casefold, compareCodePoints, lstrip, strip, stripChars } from "./unicode.ts";

/**
 * Why a change is offered: a near-miss `field` or `value`, or the fault it fixes.
 *
 * @group Did you mean
 */
export type Reason = "field" | "value" | Fault;

/**
 * Replace `[start, end)` of the text as typed with `insert`.
 *
 * @group Did you mean
 */
export interface Change {
  readonly start: number;
  readonly end: number;
  readonly insert: string;
  readonly reason: Reason;
}

/**
 * The corrected query, the changes that make it in order, and where each landed in `text`.
 *
 * @group Did you mean
 */
export interface Correction {
  readonly text: string;
  readonly changes: readonly Change[];
  readonly spans: readonly (readonly [number, number])[];
}

const REWRITTEN: readonly Fault[] = [Fault.NONE_AND_VALUE, Fault.EMPTY_ITEM, Fault.PARTLY_QUOTED, Fault.RESERVED];
const KEY = /^\w[\w-]*$/u;

/**
 * The query with its slips fixed, or `null` when there is nothing to fix. `caret` is where
 * someone is typing, for a bar: a change in the clause under it waits until the clause is done,
 * and so does the close of something still open only spaces before a caret at the end
 * (`kind:tv OR `, `genre:a, `, `(kind:tv`). A finished clause's own fix shows at once.
 *
 * `rows` are what the query searches, as a search engine checks its own suggestion: a near-miss
 * key or value is then picked by distance, then by how many rows the corrected query keeps, then
 * uses, then code point; a value that would leave no rows is not offered. Each pick is counted
 * with the query's other changes made as they are without `rows`. A key keeps its place even
 * when the query keeps nothing, since its value may be what is wrong. Fixes of reported slips
 * are offered whatever the rows.
 *
 * @group Did you mean
 */
export function correct<Row>(
  source: string,
  schema: Schema<Row>,
  vocab: Vocabulary | null = null,
  caret: number | null = null,
  rows: Iterable<Row> | null = null,
): Correction | null {
  const reader = new Reader(source, schema, vocab ?? new Vocabulary());
  let changes = reader.changes();
  if (caret !== null) changes = changes.filter((c) => !typing(source, caret, c));
  if (rows !== null) changes = counted(source, schema, changes, reader.options, [...rows]);
  return applied(source, changes);
}

/** A name or value a near-miss change could insert, and what ranks it. */
interface Option {
  readonly distance: number;
  readonly uses: number;
  /** As compared, for the code-point tie. */
  readonly value: string;
  /** As written into the query. */
  readonly insert: string;
}

/** Every candidate a slip away from `word` (see `nearest`), the nearest first. */
function options(word: string, candidates: readonly VocabEntry[], write: (value: string) => string = (v) => v): Option[] {
  const needle = fold(word);
  const limit = [...needle].length <= 4 ? 1 : 2;
  const found: Option[] = [];
  for (const entry of candidates) {
    const d = distance(needle, fold(entry.value));
    if (d > 0 && d <= limit) found.push({ distance: d, uses: entry.uses, value: entry.value, insert: write(entry.value) });
  }
  return found.toSorted((a, b) => a.distance - b.distance || b.uses - a.uses || compareCodePoints(a.value, b.value));
}

/**
 * `changes` with each near miss picked again by the rows its query keeps, counted with the
 * other changes as they were picked without rows, so no pick depends on the order.
 */
function counted<Row>(source: string, schema: Schema<Row>, changes: readonly Change[], choices: ReadonlyMap<Change, readonly Option[]>, rows: readonly Row[]): Change[] {
  const out: Change[] = [];
  for (const [i, change] of changes.entries()) {
    const offered = choices.get(change);
    if (offered === undefined || offered.length === 0) {
      out.push(change);
      continue;
    }
    const picked = recounted(source, schema, [changes.slice(0, i), change, changes.slice(i + 1)], offered, rows);
    if (picked !== null) out.push(picked);
  }
  return out;
}

/**
 * The change between `around`'s others, with the option that ranks first once the rows are
 * counted; `null` for a value whose every option leaves no rows.
 */
function recounted<Row>(
  source: string,
  schema: Schema<Row>,
  around: readonly [readonly Change[], Change, readonly Change[]],
  offered: readonly Option[],
  rows: readonly Row[],
): Change | null {
  const [before, change, after] = around;
  let best: { readonly option: Option; readonly kept: number } | null = null;
  for (const option of offered) {
    const trial = [...before, { ...change, insert: option.insert }, ...after];
    const kept = parse(applied(source, trial)?.text ?? source, schema).filter(rows).length;
    if (kept === 0 && change.reason !== "field") continue;
    if (best === null || ranksBefore(option, kept, best.option, best.kept)) best = { option, kept };
  }
  return best === null ? null : { ...change, insert: best.option.insert };
}

/** Distance, then rows kept, then uses, then code point. */
function ranksBefore(a: Option, aKept: number, b: Option, bKept: number): boolean {
  const order = a.distance - b.distance || bKept - aKept || b.uses - a.uses || compareCodePoints(a.value, b.value) || compareCodePoints(a.insert, b.insert);
  return order < 0;
}

/** What a query still being typed has open at its end, rather than wrong. */
const STILL_OPEN: ReadonlySet<Reason> = new Set([Fault.DANGLING_OR, Fault.EMPTY_ITEM, Fault.UNCLOSED_GROUP, Fault.UNCLOSED_QUOTE]);

/** Is `change` about what is still being typed at `caret`? */
function typing(source: string, caret: number, change: Change): boolean {
  const [start, end] = activeSpan(source, caret);
  if (start === end && caret !== source.length) return false;
  const inClause = change.start <= end && start <= change.end;
  const trailing = caret === source.length && STILL_OPEN.has(change.reason) && strip(source.slice(change.end, caret)) === "";
  return inClause || trailing;
}

/**
 * `changes` made to `source`, in order; `null` when there are none. For a bar that holds some
 * changes back, such as those in the clause being typed.
 */
export function applied(source: string, changes: readonly Change[]): Correction | null {
  if (changes.length === 0) return null;
  let text = "";
  let at = 0;
  const spans: (readonly [number, number])[] = [];
  for (const change of changes) {
    text += source.slice(at, change.start);
    spans.push([text.length, text.length + change.insert.length]);
    text += change.insert;
    at = change.end;
  }
  return { text: text + source.slice(at), changes, spans };
}

/**
 * Edits from `a` to `b`, counted in code points: insert, delete, replace, or swap two
 * neighbours (optimal string alignment).
 */
export function distance(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const rows: number[][] = [Array.from({ length: y.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= x.length; i++) {
    const prev = rows[i - 1] ?? [];
    const row = [i, ...Array.from({ length: y.length }, () => 0)];
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      let best = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) best = Math.min(best, (rows[i - 2]?.[j - 2] ?? 0) + 1);
      row[j] = best;
    }
    rows.push(row);
  }
  return rows.at(-1)?.at(-1) ?? 0;
}

/**
 * The candidate a slip of the keyboard away from `word`, compared folded: one edit for up to
 * four characters, two beyond; the closest, then the most used, then the first in code-point
 * order. `null` when nothing is that close, and for an exact match.
 */
export function nearest(word: string, candidates: readonly VocabEntry[]): string | null {
  return options(word, candidates)[0]?.value ?? null;
}

/**
 * `OR"dune"` read as one word, `ORdune`: a quote typed against the `OR` before it. The space it
 * was missing makes the `OR` an alternative again.
 */
function spacedOr(at: number, clause: string, faults: Set<Fault>): Change[] {
  const joined = [...OR_WORDS].find((w) => clause.startsWith(w + QUOTE));
  return joined === undefined || !faults.has(Fault.PARTLY_QUOTED)
    ? []
    : [{ start: at + joined.length, end: at + joined.length, insert: " ", reason: Fault.PARTLY_QUOTED }];
}

/** How long the run of group openers leading a token is (`(`, `-(`, `!(`), and how many. */
function leads(raw: string): readonly [number, number] {
  let i = 0;
  let opens = 0;
  for (;;) {
    const j = "-!".includes(raw.charAt(i)) && raw.charAt(i) !== "" && raw.charAt(i + 1) === "(" ? i + 1 : i;
    if (raw.charAt(j) !== "(") return [i, opens];
    i = j + 1;
    opens++;
  }
}

/** How many `)` end the text, unless it ends inside an open quote, where they are text. */
function closers(raw: string): number {
  if ((raw.split(QUOTE).length - 1) % 2) return 0;
  let n = 0;
  while (n < raw.length && raw.charAt(raw.length - 1 - n) === ")") n++;
  return n;
}

/** Is the value unquoted, or quoted whole? A value quoted in part is reported elsewhere. */
function whole(core: string): boolean {
  return !core.includes(QUOTE) || (core.startsWith(QUOTE) && core.endsWith(QUOTE) && core.split(QUOTE).length === 3);
}

/** Does `word` match anything on offer, compared as the field compares it? */
function offered<Row>(spec: Field<Row>, word: string, pool: readonly VocabEntry[]): boolean {
  if (spec.kind === "text") return pool.some((entry) => fold(entry.value).includes(fold(word)));
  if (spec.kind === "enum") {
    const wanted = fold(spec.normalize === null ? word : spec.normalize(word));
    return pool.some((entry) => fold(entry.value) === wanted);
  }
  return pool.some((entry) => fold(entry.value) === fold(word));
}

/** Walks the tokens as the parser does, keeping the depth that decides which `)` close. */
class Reader<Row> {
  readonly #source: string;
  readonly #schema: Schema<Row>;
  readonly #vocab: Vocabulary;
  readonly #diagnostics;
  /** Every option each near-miss change had, for `correct` to count rows over. */
  readonly options = new Map<Change, readonly Option[]>();

  constructor(source: string, schema: Schema<Row>, vocab: Vocabulary) {
    this.#source = source;
    this.#schema = schema;
    this.#vocab = vocab;
    this.#diagnostics = parse(source, schema).diagnostics;
  }

  /** What the parser reported about this token: a key, a character, or all of it. */
  #faultsIn(start: number, end: number): Set<Fault> {
    return new Set(this.#diagnostics.filter((d) => start <= d.start && d.end <= end).map((d) => d.fault));
  }

  /** The changes inside one token: one layer, the bluntest slip first. */
  #token(at: number, raw: string, lead: number, closes: number, strays: number, faults: Set<Fault>): Change[] {
    const end = raw.length - closes;
    if (faults.has(Fault.STRAY_CLOSE) && strays > 0) return [{ start: at + end, end: at + end + strays, insert: "", reason: Fault.STRAY_CLOSE }];
    if (faults.has(Fault.UNCLOSED_QUOTE)) return [{ start: at + raw.length, end: at + raw.length, insert: QUOTE, reason: Fault.UNCLOSED_QUOTE }];
    const clause = raw.slice(lead, end);
    const sign = clause.startsWith("-") || clause.startsWith("!") ? 1 : 0;
    const colon = separated(clause, ":")[0]?.[1] ?? clause.length;
    if (colon >= clause.length) return spacedOr(at + lead, clause, faults); // a bare word: nothing to be near
    const start = at + lead;
    const [out, spec] = this.#key(start + sign, clause.slice(sign, colon), faults);
    if (spec === undefined || faults.has(Fault.MIXED_LIST)) return out;
    const valueAt = start + colon + 1;
    const value = clause.slice(colon + 1);
    const fixed = REWRITTEN.find((f) => faults.has(f));
    return fixed === undefined ? [...out, ...this.#nearValues(spec, valueAt, value)] : [...out, ...this.#rewritten(clause, spec, valueAt, value, fixed)];
  }

  /**
   * The key at `at`, and its field: when it names none, each segment of its path that names
   * nothing is swapped for the nearest name that fits there (a relation before a `.`, a field
   * at the end), as long as the whole path then resolves.
   */
  #key(at: number, head: string, faults: Set<Fault>): [Change[], Field<Row> | undefined] {
    const [, spec] = stepped(head, this.#schema);
    if (spec !== undefined || !faults.has(Fault.UNKNOWN_FIELD)) return [[], spec];
    const segments = head.split(".");
    const names = segments.map((segment, i) => this.#nearSegment(segment, i === segments.length - 1));
    if (names.includes(null)) return [[], undefined];
    const [, fixed] = stepped(names.join("."), this.#schema);
    if (fixed === undefined) return [[], undefined];
    const out: Change[] = [];
    let start = at;
    for (const [i, segment] of segments.entries()) {
      const name = names[i] ?? segment;
      if (name !== segment) {
        const change: Change = { start, end: start + segment.length, insert: name, reason: "field" };
        this.options.set(change, options(segment, i === segments.length - 1 ? this.#keys() : this.#relations()));
        out.push(change);
      }
      start += segment.length + 1;
    }
    return [out, fixed];
  }

  /** `segment` if it names a field (`last`) or a relation (before a `.`); else the nearest name that does; else `null`. */
  #nearSegment(segment: string, last: boolean): string | null {
    if (!KEY.test(segment)) return null;
    if (last) return this.#schema.field(segment) === undefined ? nearest(segment, this.#keys()) : segment;
    return this.#schema.relation(segment) === undefined ? nearest(segment, this.#relations()) : segment;
  }

  #keys(): VocabEntry[] {
    return [...this.#schema.fields.values()].flatMap((spec) => [spec.name, ...spec.aliases].map((name) => ({ value: name, uses: 0 })));
  }

  #relations(): VocabEntry[] {
    return [...this.#schema.relations.values()].flatMap((spec) => [spec.name, ...spec.aliases].map((name) => ({ value: name, uses: 0 })));
  }

  /** The value written out as the parser read it: what quoting or a dropped item fixes. */
  #rewritten(clause: string, spec: Field<Row>, at: number, value: string, fault: Fault): Change[] {
    const read = parse(clause, this.#schema).terms;
    const [first] = read;
    if (first?.field !== spec.name || read.length !== 1) return [];
    // `none+x` can never hold; `none,x` was meant.
    const t = fault === Fault.NONE_AND_VALUE ? { ...first, every: false } : first;
    const written = valuesOf(t, this.#schema);
    return written === value ? [] : [{ start: at, end: at + value.length, insert: written, reason: fault }];
  }

  /** Each value that matches nothing on offer, swapped for the nearest that does. */
  #nearValues(spec: Field<Row>, at: number, value: string): Change[] {
    if (spec.kind !== "text" && spec.kind !== "enum" && spec.kind !== "flag") return [];
    const pool = this.#schema.completions(spec.name, this.#vocab).map(([entry]) => entry);
    if (pool.length === 0) return [];
    const extra = unquoted(spec);
    const out: Change[] = [];
    const spans = separated(value, extra.includes("+") ? "," : ",+");
    for (const [lo, hi] of spans) {
      const segment = value.slice(lo, hi);
      const core = strip(segment);
      if (core === "" || !whole(core)) continue;
      const word = stripChars(core, QUOTE);
      if (casefold(word) === NOTHING || offered(spec, word, pool)) continue;
      const near = options(word, pool, (v) => quote(v, extra));
      const [best] = near;
      if (best === undefined) continue;
      const left = lo + segment.length - lstrip(segment).length;
      const change: Change = { start: at + left, end: at + left + core.length, insert: best.insert, reason: "value" };
      this.options.set(change, near);
      out.push(change);
    }
    return out;
  }

  changes(): Change[] {
    const out: Change[] = [];
    let depth = 0;
    let before = 0;
    const tokens = lex(normalizeQuotes(this.#source));
    for (const token of tokens) {
      const raw = this.#source.slice(token.start, token.end);
      const faults = this.#faultsIn(token.start, token.end);
      if (token.body.isFree("OR") || token.body.isFree("|")) {
        if (faults.has(Fault.DANGLING_OR)) out.push({ start: before, end: token.end, insert: "", reason: Fault.DANGLING_OR });
        before = token.end;
        continue;
      }
      const [lead, opens] = leads(raw);
      const closes = closers(raw.slice(lead));
      depth += opens;
      const taken = Math.min(closes, depth);
      depth -= taken;
      out.push(...this.#token(token.start, raw, lead, closes, closes - taken, faults));
      before = token.end;
    }
    if (depth > 0 && this.#diagnostics.some((d) => d.fault === Fault.UNCLOSED_GROUP)) {
      const end = this.#source.length;
      out.push({ start: end, end, insert: ")".repeat(depth), reason: Fault.UNCLOSED_GROUP });
    }
    return out.toSorted((a, b) => a.start - b.start || a.end - b.end);
  }
}
