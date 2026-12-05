/**
 * The parsed tree as data: JSON to store, send or edit, and an outline to read.
 *
 * A query's tree (`Query.expr`) is already plain objects, built and taken apart like any other.
 * These are for looking at it from outside: `toJson` writes it as the JSON the Python package
 * reads and writes too, `fromJson` reads that back, and `outline` draws it as a few lines of
 * text, to log while debugging or show in a panel.
 */

import type { Expr, NumRange, Term } from "./tree.ts";

/**
 * A bound is a number, or a string where JSON has no number to write: `took:>1e999` is open
 * above infinity, and NaN is no number at all.
 *
 * @group Query trees
 */
export type JsonBound = number | "inf" | "-inf" | "nan" | null;

// Type aliases, not interfaces: an alias is assignable to a general JSON type (`{ [key: string]:
// Json }`), and an interface, having no index signature, is not.
/* eslint-disable @typescript-eslint/consistent-type-definitions */
/**
 * A `NumRange` as JSON.
 *
 * @group Query trees
 */
export type JsonRange = {
  lo: JsonBound;
  hi: JsonBound;
  loStrict: boolean;
  hiStrict: boolean;
};

/**
 * A `Term` as JSON: every field is written, defaults included.
 *
 * @group Query trees
 */
export type JsonTerm = {
  kind: "term";
  field: string;
  values: string[];
  ranges: JsonRange[];
  negated: boolean;
  absent: boolean;
  via: string[];
  every: boolean;
};

/**
 * An `And` or an `Or` as JSON.
 *
 * @group Query trees
 */
export type JsonGroup = {
  kind: "and" | "or";
  parts: JsonExpr[];
};

/**
 * A `Not` as JSON.
 *
 * @group Query trees
 */
export type JsonNot = {
  kind: "not";
  inner: JsonExpr;
};

/* eslint-enable @typescript-eslint/consistent-type-definitions */

/**
 * A query tree as JSON, the same in both packages (Python's `JsonExpr`).
 *
 * @group Query trees
 */
export type JsonExpr = JsonTerm | JsonGroup | JsonNot;

// --- to JSON --------------------------------------------------------------------------------
// A number, or the string JSON writes in its place: two types on purpose.
// eslint-disable-next-line sonarjs/function-return-type
function bound(n: number | null): JsonBound {
  if (n === null) return null;
  if (Number.isNaN(n)) return "nan";
  if (n === Infinity) return "inf";
  if (n === -Infinity) return "-inf";
  return n;
}

/**
 * `expr` as JSON-ready data: objects, arrays, strings, numbers and booleans.
 *
 * `JSON.stringify` writes it; `fromJson` reads it back to an equal tree, here or in the Python
 * package. An infinite or NaN bound is written as `"inf"`, `"-inf"` or `"nan"`.
 *
 * @group Query trees
 */
export function toJson(expr: Expr): JsonExpr {
  switch (expr.kind) {
    case "term": {
      return {
        kind: "term",
        field: expr.field,
        values: [...expr.values],
        ranges: expr.ranges.map((r) => ({ lo: bound(r.lo), hi: bound(r.hi), loStrict: r.loStrict, hiStrict: r.hiStrict })),
        negated: expr.negated,
        absent: expr.absent,
        via: [...expr.via],
        every: expr.every,
      };
    }
    case "and":
    case "or": {
      return { kind: expr.kind, parts: expr.parts.map((p) => toJson(p)) };
    }
    case "not": {
      return { kind: "not", inner: toJson(expr.inner) };
    }
  }
}

// --- from JSON ------------------------------------------------------------------------------
type Fields = Readonly<Record<string, unknown>>;

const shown = (data: unknown): string => (data === undefined ? "nothing" : JSON.stringify(data));

function object(data: unknown, where: string): Fields {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new TypeError(`${where}: expected an object, got ${shown(data)}`);
  }
  return data as Fields;
}

function list(data: unknown, where: string): readonly unknown[] {
  if (!Array.isArray(data)) throw new TypeError(`${where}: expected a list, got ${shown(data)}`);
  return data;
}

function strings(data: unknown, where: string): string[] {
  const items = list(data, where);
  if (items.some((v) => typeof v !== "string")) throw new TypeError(`${where}: expected a list of strings, got ${shown(data)}`);
  return items as string[];
}

function flag(data: unknown, where: string): boolean {
  if (typeof data !== "boolean") throw new TypeError(`${where}: expected true or false, got ${shown(data)}`);
  return data;
}

function number(data: unknown, where: string): number | null {
  if (data === null || data === undefined) return null;
  if (data === "inf") return Infinity;
  if (data === "-inf") return -Infinity;
  if (data === "nan") return NaN;
  if (typeof data !== "number") throw new TypeError(`${where}: expected a number, got ${shown(data)}`);
  return data;
}

function range(data: unknown, where: string): NumRange {
  const o = object(data, where);
  return {
    lo: number(o["lo"], `${where}.lo`),
    hi: number(o["hi"], `${where}.hi`),
    loStrict: flag(o["loStrict"] ?? false, `${where}.loStrict`),
    hiStrict: flag(o["hiStrict"] ?? false, `${where}.hiStrict`),
  };
}

function termOf(o: Fields, where: string): Term {
  const field = o["field"];
  if (typeof field !== "string") throw new TypeError(`${where}.field: expected a string, got ${shown(field)}`);
  return {
    kind: "term",
    field,
    values: strings(o["values"] ?? [], `${where}.values`),
    ranges: list(o["ranges"] ?? [], `${where}.ranges`).map((r, i) => range(r, `${where}.ranges[${String(i)}]`)),
    negated: flag(o["negated"] ?? false, `${where}.negated`),
    absent: flag(o["absent"] ?? false, `${where}.absent`),
    via: strings(o["via"] ?? [], `${where}.via`),
    every: flag(o["every"] ?? false, `${where}.every`),
  };
}

function read(data: unknown, where: string): Expr {
  const o = object(data, where);
  const kind = o["kind"];
  switch (kind) {
    case "term": {
      return termOf(o, where);
    }
    case "and":
    case "or": {
      const parts = list(o["parts"] ?? [], `${where}.parts`).map((p, i) => read(p, `${where}.parts[${String(i)}]`));
      return { kind, parts };
    }
    case "not": {
      return { kind: "not", inner: read(o["inner"], `${where}.inner`) };
    }
    default: {
      throw new TypeError(`${where}.kind: expected term, and, or or not, got ${shown(kind)}`);
    }
  }
}

/**
 * The tree `toJson` wrote, from data as `JSON.parse` gives it.
 *
 * A term needs its `kind` and `field`; whatever else it leaves out takes its default (no values,
 * no ranges, every flag off), so a tree written by hand stays short. Throws a `TypeError` naming
 * the first place the data is not a tree.
 *
 * @group Query trees
 */
export function fromJson(data: unknown): Expr {
  return read(data, "expr");
}

// --- outline --------------------------------------------------------------------------------
function written(n: number): string {
  if (n === Infinity) return "∞";
  if (n === -Infinity) return "-∞";
  return String(n);
}

/** `r` in interval notation: `[2020, ∞)`, a round bracket at an end it excludes. */
function windowOf(r: NumRange): string {
  const opened = r.lo === null || r.loStrict ? "(" : "[";
  const closed = r.hi === null || r.hiStrict ? ")" : "]";
  return `${opened}${r.lo === null ? "-∞" : written(r.lo)}, ${r.hi === null ? "∞" : written(r.hi)}${closed}`;
}

function line(expr: Expr): string {
  if (expr.kind !== "term") return expr.kind;
  const flags = [expr.absent && "absent", expr.negated && "negated", expr.every && "every"].filter((f) => f !== false);
  const words = [
    "term",
    [...expr.via, expr.field].join("."),
    ...expr.values.map((v) => JSON.stringify(v)),
    ...expr.ranges.map((r) => windowOf(r)),
    ...flags,
  ];
  return words.join(" ");
}

function children(expr: Expr): readonly Expr[] {
  switch (expr.kind) {
    case "term": {
      return [];
    }
    case "not": {
      return [expr.inner];
    }
    default: {
      return expr.parts;
    }
  }
}

function drawn(expr: Expr, lead: string, out: string[]): void {
  const below = children(expr);
  for (const [i, child] of below.entries()) {
    const last = i === below.length - 1;
    out.push(`${lead}${last ? "└─ " : "├─ "}${line(child)}`);
    drawn(child, lead + (last ? " ".repeat(3) : "│  "), out);
  }
}

/**
 * `expr` drawn as a tree, one node a line, for reading while debugging.
 *
 * A term's line is its field (behind any relations it goes through, dotted, as typed), its
 * values as JSON strings, its ranges in interval notation and the flags it has set:
 *
 * ```text
 * and
 * ├─ term title "out"
 * ├─ term kind "game" negated
 * └─ or
 *    ├─ term year [2020, ∞)
 *    └─ term genre absent
 * ```
 *
 * The same tree gives the same text in both packages. It is for people: to keep a tree or read
 * one back, use `toJson`.
 *
 * @group Query trees
 */
export function outline(expr: Expr): string {
  const out = [line(expr)];
  drawn(expr, "", out);
  return out.join("\n");
}
