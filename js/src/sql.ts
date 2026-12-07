/**
 * `catsearch/sql`: what a database can decide of a query, as a WHERE clause with bound values,
 * for rows that live in a database or are too many to filter in memory. The TypeScript side of
 * `textual_catsearch.sql`, which says why each rule is what it is.
 *
 * ```ts
 * import { DatabaseSync } from "node:sqlite";
 * import { parse } from "catsearch";
 * import { sqlFold, toSql } from "catsearch/sql";
 *
 * db.function("catsearch_fold", { deterministic: true }, sqlFold);
 * const where = toSql(query.expr, schema, { kind: "kind", year: "year" });
 * const found = db.prepare(`SELECT * FROM works WHERE ${where.sql}`).all(...where.params);
 * const rows = where.exact ? found : query.filter(found.map(toRow));
 * ```
 *
 * `toSql` keeps every row the query keeps (a superset) and says whether it keeps only those
 * (`exact`); where it is not exact, filter what comes back with the query itself. The column
 * map is written by the program, never by the person typing.
 *
 * @module catsearch/sql
 */

import { singles } from "./evaluate.ts";
import type { Field, Schema } from "./schema.ts";
import { fold as foldText } from "./text.ts";
import type { Expr, NumRange, Term } from "./tree.ts";

/**
 * A bound value: folded text, or a number.
 *
 * @group SQL
 */
export type Param = string | number;

/**
 * Field name to the SQL for its column; for a flag field, flag name to its SQL, or `null` for a
 * flag only the evaluator can answer.
 *
 * @group SQL
 */
export type Columns = Readonly<Record<string, string | Readonly<Record<string, string | null>>>>;

/**
 * A WHERE clause: `sql` with a placeholder for each of `params`, in order. `exact` is true when
 * it keeps exactly the rows the query keeps; otherwise it keeps more, and the query's own filter
 * has to run over what it returns.
 *
 * @group SQL
 */
export interface Where {
  readonly sql: string;
  readonly params: readonly Param[];
  readonly exact: boolean;
}

/**
 * What `toSql` takes beyond the query: `fold` names the registered fold function (default
 * `catsearch_fold`), `placeholder` is `?` (default) or `$` for `$1` and on, counted from `first`.
 *
 * @group SQL
 */
export interface SqlOptions {
  readonly fold?: string;
  readonly placeholder?: "?" | "$";
  readonly first?: number;
}

/**
 * The global TextDecoder, in every engine and in Node, but not declared by the types the core is
 * built with (es2023, no DOM, no Node); declared here, for this module only.
 */
declare const TextDecoder: new () => { decode: (bytes: Uint8Array) => string };

/**
 * `fold`, as a database function: NULL stays NULL, anything else is folded as text. Register it
 * once per connection under the name `toSql` is given as `fold`:
 * `db.function("catsearch_fold", { deterministic: true }, sqlFold)` with `node:sqlite`.
 *
 * @group SQL
 */
export function sqlFold(value: string | number | bigint | Uint8Array | null): string | null {
  if (value === null) return null;
  // As Python's `decode("utf-8", "replace")`.
  if (value instanceof Uint8Array) return foldText(new TextDecoder().decode(value));
  return foldText(typeof value === "string" ? value : String(value));
}

// --- clauses ---------------------------------------------------------------------------------
interface Bind {
  readonly value: Param;
}

type Piece = string | Bind;

/** SQL as pieces, its values still apart from its text so a discarded branch binds nothing. */
interface Clause {
  readonly pieces: readonly Piece[];
  readonly exact: boolean;
  /** `true` and `false` for the two constants that fold away when joined; `null` otherwise. */
  readonly constant: boolean | null;
}

const TRUE: Clause = { pieces: ["TRUE"], exact: true, constant: true };
/** What SQL cannot ask: keep every row, and let the evaluator decide. */
const ANYTHING: Clause = { pieces: ["TRUE"], exact: false, constant: true };
const FALSE: Clause = { pieces: ["FALSE"], exact: true, constant: false };

function sql(pieces: readonly Piece[], exact = true): Clause {
  return { pieces, exact, constant: null };
}

function joined(clauses: readonly Clause[], word: string): Piece[] {
  return ["(", ...clauses.flatMap((c, i) => [...(i > 0 ? [` ${word} `] : []), ...c.pieces]), ")"];
}

/** Every clause: `FALSE` if one is (exactly), and `TRUE` drops out. */
function all(clauses: readonly Clause[]): Clause {
  if (clauses.some((c) => c.constant === false)) return FALSE;
  const exact = clauses.every((c) => c.exact);
  const rest = clauses.filter((c) => c.constant === null);
  const [only] = rest;
  if (only === undefined) return exact ? TRUE : ANYTHING;
  return sql(rest.length === 1 ? only.pieces : joined(rest, "AND"), exact);
}

/** Some clause: `TRUE` if one is (exactly so if that one is), and `FALSE` drops out. */
function any(clauses: readonly Clause[]): Clause {
  if (clauses.includes(TRUE)) return TRUE;
  if (clauses.includes(ANYTHING)) return ANYTHING;
  const exact = clauses.every((c) => c.exact);
  const rest = clauses.filter((c) => c.constant === null);
  const [only] = rest;
  if (only === undefined) return FALSE;
  return sql(rest.length === 1 ? only.pieces : joined(rest, "OR"), exact);
}

/** The rows `clause` does not keep; only pushed down when `clause` is exact. */
function not(clause: Clause): Clause {
  if (!clause.exact) return ANYTHING;
  if (clause.constant !== null) return clause.constant ? FALSE : TRUE;
  return sql(["(NOT ", ...clause.pieces, ")"]);
}

// --- leaves ----------------------------------------------------------------------------------
/** Each distinct value folded, but for one with a lone surrogate, which no database holds. */
function needles(values: readonly string[]): string[] {
  const folded = [...new Set(values.map((v) => foldText(v)))];
  return folded.filter((n) => [...n].every((c) => !((c.codePointAt(0) ?? 0) >= 0xD8_00 && (c.codePointAt(0) ?? 0) <= 0xDF_FF)));
}

function like(needle: string): string {
  const escaped = needle.replaceAll("\\", "\\\\").replaceAll("%", String.raw`\%`).replaceAll("_", String.raw`\_`);
  return `%${escaped}%`;
}

/** A folded substring of the column, for any value; `''` holds nothing, as in the rows. */
function text(column: string, values: readonly string[], fold: string): Clause {
  const found = needles(values);
  if (found.length === 0) return FALSE;
  const tests = found.flatMap((n, i): Piece[] => [...(i > 0 ? [" OR "] : []), `${fold}(${column}) LIKE `, { value: like(n) }, " ESCAPE '\\'"]);
  return sql([`(COALESCE(${column}, '') <> '' AND (`, ...tests, "))"]);
}

/** The column, folded, is one of the values, normalised and folded. */
function oneOf(column: string, values: readonly string[], fold: string): Clause {
  const found = needles(values);
  if (found.length === 0) return FALSE;
  const binds = found.flatMap((n, i): Piece[] => [...(i > 0 ? [", "] : []), { value: n }]);
  return sql([`(COALESCE(${column}, '') <> '' AND ${fold}(${column}) IN (`, ...binds, "))"]);
}

function within(column: string, ranges: readonly NumRange[]): Clause {
  return any(
    ranges.map((r) => {
      const pieces: Piece[] = [`(${column} IS NOT NULL`];
      if (r.lo !== null) pieces.push(` AND ${column} ${r.loStrict ? ">" : ">="} `, { value: r.lo });
      if (r.hi !== null) pieces.push(` AND ${column} ${r.hiStrict ? "<" : "<="} `, { value: r.hi });
      return sql([...pieces, ")"]);
    }),
  );
}

/** Any asked flag that the field has: its SQL, read with NULL as false. */
function flagged(asked: readonly string[], flags: Iterable<string>, said: ReadonlyMap<string, string | null>): Clause {
  const wanted = new Set(asked.map((v) => foldText(v)));
  const parts: Clause[] = [];
  for (const name of flags) {
    if (!wanted.has(foldText(name))) continue;
    const given = said.get(name) ?? null;
    parts.push(given === null ? ANYTHING : sql([`COALESCE((${given}), FALSE)`]));
  }
  return any(parts);
}

type Mapped = string | ReadonlyMap<string, string | null>;

/** Does any of the clause's values hold: `holdsValue` in the evaluator, in SQL. */
function value<Row>(term: Term, spec: Field<Row>, mapped: Mapped, fold: string): Clause {
  if (spec.kind === "flag") return typeof mapped === "string" ? ANYTHING : flagged(term.values, spec.flags.keys(), mapped);
  if (typeof mapped !== "string") return ANYTHING; // refused by refusal(); nothing else is mapped
  switch (spec.kind) {
    case "text": {
      return text(mapped, term.values, fold);
    }
    case "enum": {
      const normalize = spec.normalize;
      return oneOf(mapped, normalize === null ? term.values : term.values.map((v) => normalize(v)), fold);
    }
    case "number": {
      return within(mapped, term.ranges);
    }
    case "custom": {
      return ANYTHING;
    }
  }
}

/** The row has nothing under the field (`none`). */
function nothing<Row>(spec: Field<Row>, mapped: Mapped): Clause {
  if (spec.kind === "flag") return FALSE; // a flag field has no values to be absent
  if (typeof mapped !== "string") return ANYTHING;
  return sql([spec.kind === "number" ? `(${mapped} IS NULL)` : `(COALESCE(${mapped}, '') = '')`]);
}

/** The clause before its sign: `none` OR-ed with the values, or for `+` AND-ed. */
function asked<Row>(term: Term, spec: Field<Row>, mapped: Mapped, fold: string): Clause {
  const none = term.absent ? [nothing(spec, mapped)] : [];
  return term.every ? all([...none, ...singles(term, spec).map((one) => value(one, spec, mapped, fold))]) : any([...none, value(term, spec, mapped, fold)]);
}

class Builder<Row> {
  readonly schema: Schema<Row>;
  readonly columns: ReadonlyMap<string, Mapped>;
  readonly fold: string;

  constructor(schema: Schema<Row>, columns: ReadonlyMap<string, Mapped>, fold: string) {
    this.schema = schema;
    this.columns = columns;
    this.fold = fold;
  }

  clause(expr: Expr): Clause {
    switch (expr.kind) {
      case "term": {
        return this.term(expr);
      }
      case "and": {
        return all(expr.parts.map((p) => this.clause(p)));
      }
      case "or": {
        return any(expr.parts.map((p) => this.clause(p)));
      }
      case "not": {
        return not(this.clause(expr.inner));
      }
    }
  }

  term(t: Term): Clause {
    const spec = this.schema.field(t.field);
    if (spec === undefined) return t.negated ? TRUE : FALSE; // the evaluator answers no, before the sign
    const mapped = this.columns.get(spec.name);
    if (mapped === undefined || t.via.length > 0 || this.schema.declared(t.field) === undefined) return ANYTHING;
    const clause = asked(t, spec, mapped, this.fold);
    return t.negated ? not(clause) : clause;
  }
}

// --- the map, checked ------------------------------------------------------------------------
const NAME = /^[A-Za-z_]\w*$/;

/** A flag field's map covers its flags and nothing else. */
function flagRefusal(name: string, flags: readonly string[], mapped: readonly string[]): string | null {
  const missing = flags.filter((f) => !mapped.includes(f));
  if (missing.length > 0) return `flag field "${name}" has no SQL for ${missing.join(", ")}: give each its SQL, or None (null) to leave it to the evaluator`;
  const extra = mapped.filter((f) => !flags.includes(f));
  return extra.length > 0 ? `flag field "${name}" has no flag ${extra.join(", ")}` : null;
}

/** Why `name` cannot be mapped to `mapped`; `null` when it can. */
function refusal<Row>(schema: Schema<Row>, name: string, mapped: Mapped): string | null {
  const spec = schema.fields.get(name);
  if (spec === undefined) {
    const named = schema.declared(name);
    return named === undefined ? `"${name}" is no field of the schema` : `"${name}" is an alias of "${named.name}": map the field by its name`;
  }
  if (spec.kind === "custom") return `"${name}" is a custom field: its test is code SQL cannot run, so leave it out`;
  if (spec.kind === "flag") {
    return typeof mapped === "string" ? `"${name}" is a flag field: map each flag to its SQL` : flagRefusal(name, [...spec.flags.keys()], [...mapped.keys()]);
  }
  if (typeof mapped !== "string") return `"${name}" holds values, not flags: map it to the SQL for its column`;
  return mapped.trim() === "" ? `"${name}" is mapped to no SQL` : null;
}

function checked<Row>(schema: Schema<Row>, columns: Columns, fold: string): Map<string, Mapped> {
  if (!NAME.test(fold)) throw new Error(`fold function "${fold}" is not a plain SQL name`);
  const out = new Map<string, Mapped>();
  for (const [name, given] of Object.entries(columns)) {
    const mapped: Mapped = typeof given === "string" ? given : new Map(Object.entries(given));
    const why = refusal(schema, name, mapped);
    if (why !== null) throw new Error(why);
    out.set(name, mapped);
  }
  return out;
}

// --- the whole query -------------------------------------------------------------------------
/**
 * What a database can decide of `expr`: exact where it can be, a superset where not. `columns`
 * maps fields to SQL; a map that names something the schema has no field for, maps a custom
 * field, or leaves out a flag of a flag field, is refused with an `Error`. A negation or an
 * alternative is pushed down only when what is under it is exact; anything the map does not
 * cover keeps every row. With `exact` false, filter what comes back with the query itself.
 *
 * @group SQL
 */
export function toSql<Row>(expr: Expr, schema: Schema<Row>, columns: Columns, options: SqlOptions = {}): Where {
  const fold = options.fold ?? "catsearch_fold";
  const mapped = checked(schema, columns, fold);
  const first = options.first ?? 1;
  if (!Number.isSafeInteger(first) || first < 1) throw new Error(`$ placeholders count from 1, not ${String(first)}`);
  const clause = new Builder(schema, mapped, fold).clause(expr);
  let text = "";
  const params: Param[] = [];
  for (const piece of clause.pieces) {
    if (typeof piece === "string") {
      text += piece;
      continue;
    }
    params.push(piece.value);
    text += options.placeholder === "$" ? `$${String(first + params.length - 1)}` : "?";
  }
  return { sql: text, params, exact: clause.exact };
}
