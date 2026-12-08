/**
 * `toSql` against SQLite (`node:sqlite`): never loses a row the query keeps, and keeps only those
 * when exact. The TypeScript side of tests/test_sql.py, over the same column maps.
 */

import { DatabaseSync } from "node:sqlite";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parse, quote } from "../src/index.ts";
import type { Schema } from "../src/index.ts";
import { sqlFold, toSql } from "../src/sql.ts";
import type { Where } from "../src/sql.ts";
import { BUCKETS, CATALOG, columnsOf, madeRows, schemaOf, sqlRowOf, work } from "./harness/schemas.ts";
import type { SchemaName } from "./harness/schemas.ts";

const opts = { numRuns: Number(process.env["FC_RUNS"] ?? 400) };

// Words the rows carry and the queries ask for, with what LIKE and folding make awkward.
const WORDS = [
  "tv", "movie", "game", "film", "TV", "Café", "cafe", "CAFE", "50%", "50", "a_b", "ab",
  String.raw`back\slash`, "x'y", "", "watched", "want", "GET", "post", "del", "delete", "Straße",
  "strasse", "İstanbul", "istanbul", "o", "%", "_", "\u{200B}", "́",
]; // prettier-ignore
const word = fc.constantFrom(...WORDS);
const number = fc.oneof(
  fc.integer({ min: -3, max: 12 }),
  fc.constantFrom(2 ** 53 + 1, 2 ** 62, -(2 ** 63), 300, 300.5, 0, Infinity, -Infinity),
  fc.double({ min: -20, max: 8000, noNaN: true }),
);

const rows: Record<SchemaName, fc.Arbitrary<unknown>> = {
  catalog: fc
    .record({
      title: word,
      kind: fc.constantFrom("movie", "tv", "game", "", "TV", "Film", "café"),
      season: fc.oneof(fc.constant(null), fc.integer({ min: -2, max: 12 }), fc.constantFrom(2 ** 62, -(2 ** 63))),
      state: fc.constantFrom("want", "watching", "watched", "dropped", "", "WATCHED"),
      bucket: fc.constantFrom(...BUCKETS, ""),
      freshness: fc.constantFrom("fresh", "aging", "stale", ""),
      early_access: fc.boolean(),
      genres: fc.array(word, { maxLength: 2 }),
    })
    .map((w) => work(w)),
  units: fc.record({
    name: word,
    took: fc.oneof(fc.double({ min: -1, max: 8000, noNaN: true }), fc.constantFrom(300, 300.5, 0, Infinity, NaN)),
    year: fc.oneof(fc.integer({ min: 1990, max: 2030 }), fc.constantFrom(2 ** 62, -(2 ** 63))),
  }),
  dynamic: fc
    .record({
      text: word,
      fields: fc.dictionary(fc.constantFrom("method", "status"), fc.constantFrom("GET", "post", "del", "", "500")),
      level: fc.integer({ min: -1, max: 9 }),
    })
    .map((d) => madeRows("dynamic", [d])[0]),
};

const NUMBERS = new Set(["season", "took", "year", "level"]);

/** Clauses over the mapped fields (and one that is not), with the rows' own words. */
function clauses(name: SchemaName): fc.Arbitrary<string> {
  const keys = [...Object.keys(columnsOf(name)), ...(name === "catalog" ? ["genre", "platform"] : ["re"])];
  const values = (key: string): fc.Arbitrary<string[]> => {
    if (key === "is") return fc.array(fc.constantFrom(...BUCKETS, "fresh", "stale", "early-access", "blocked", "nope"), { minLength: 1, maxLength: 2 });
    if (NUMBERS.has(key)) {
      const one = fc.tuple(fc.constantFrom("", ">", ">=", "<", "<="), number).map(([op, n]) => `${op}${String(n)}`);
      return fc.tuple(fc.array(one, { minLength: 1, maxLength: 2 }), fc.constantFrom([], ["1..5"], ["5m..1h"], ["soon"])).map(([a, b]) => [...a, ...b]);
    }
    return fc.array(word.map((w) => quote(w)), { minLength: 1, maxLength: 2 });
  };
  const clause = fc
    .constantFrom(...keys)
    .chain((key) => fc.tuple(fc.constant(key), values(key), fc.constantFrom([], [], ["none"]), fc.constantFrom("", "", "-"), fc.constantFrom(",", "+")))
    .map(([key, vs, none, sign, joiner]) => `${sign}${key}:${[...vs, ...none].join(joiner)}`);
  return fc.tuple(fc.array(clause, { minLength: 1, maxLength: 4 }), fc.constantFrom(" ", " OR "), fc.nat(2)).map(([parts, glue, shape]) => {
    const text = parts.join(glue);
    if (shape === 1) return `-(${text})`;
    return shape === 2 ? `(${text}) OR ${parts[0] ?? ""}` : text;
  });
}

function table(name: SchemaName, made: readonly unknown[]): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.function("catsearch_fold", { deterministic: true }, sqlFold);
  const example = { catalog: work({}), units: { name: "x", took: 0, year: 2020 }, dynamic: madeRows("dynamic", [{ text: "x", fields: {} }])[0] };
  const keys = Object.keys(sqlRowOf(name, example[name]));
  // The table's own column names and placeholders: no value reaches the SQL text.
  // eslint-disable-next-line unicorn/no-unsafe-sqlite-interpolation
  db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, ${keys.join(", ")})`);
  // eslint-disable-next-line unicorn/no-unsafe-sqlite-interpolation
  const insert = db.prepare(`INSERT INTO t VALUES (${Array.from({ length: keys.length + 1 }, () => "?").join(", ")})`);
  for (const [i, row] of made.entries()) insert.run(i, ...Object.values(sqlRowOf(name, row)));
  return db;
}

function kept(db: DatabaseSync, where: Where): Set<number> {
  // The clause under test, whose values are bound.
  return new Set(db.prepare(`SELECT id FROM t WHERE ${where.sql}`).all(...where.params).map((r) => Number(r["id"])));
}

const NAMES: readonly SchemaName[] = ["catalog", "units", "dynamic"];

describe("toSql against SQLite", () => {
  it.each(NAMES)("never loses a row of %s, and keeps only them when exact", (name) => {
    const schema = schemaOf(name) as Schema<unknown>;
    fc.assert(
      fc.property(clauses(name), fc.array(rows[name], { maxLength: 8 }), (source, made) => {
        const query = parse(source, schema);
        const where = toSql(query.expr, schema, columnsOf(name));
        const keeps = new Set([...made.keys()].filter((i) => query.matches(made[i])));
        const db = table(name, made);
        const found = kept(db, where);
        db.close();
        expect([...keeps].filter((i) => !found.has(i))).toEqual([]);
        if (where.exact) expect([...found].toSorted((a, b) => a - b)).toEqual([...keeps].toSorted((a, b) => a - b));
      }),
      opts,
    );
  });

  it.each([
    ["units", 'name:"\u{200B}"', [{ name: "", took: 0, year: 2020 }, { name: "x", took: 0, year: 2020 }]],
    ["catalog", 'kind:"́"', [work({ kind: "" })]],
    ["dynamic", "-method:none", madeRows("dynamic", [{ text: "x", fields: { method: "" } }, { text: "y", fields: {} }])],
  ] as const)("treats '' as nothing in %s: %s", (name, source, made) => {
    const schema = schemaOf(name) as Schema<unknown>;
    const query = parse(source, schema);
    const where = toSql(query.expr, schema, columnsOf(name));
    const db = table(name, made);
    expect([...kept(db, where)]).toEqual([...made.keys()].filter((i) => query.matches(made[i])));
    db.close();
  });
});

describe("toSql", () => {
  it("leaves what the map does not cover to the evaluator", () => {
    for (const source of ["genre:horror", "platform:netflix", "sequel-of.kind:tv", "is:blocked", "-genre:horror"]) {
      expect(toSql(parse(source, CATALOG).expr, CATALOG, columnsOf("catalog"))).toEqual({ sql: "TRUE", params: [], exact: false });
    }
  });

  it("only ever binds a value, whatever is typed", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 20 }), (value) => {
        const units = schemaOf("units") as Schema<unknown>;
        const typed = toSql(parse(`name:${quote(value)}`, units).expr, units, columnsOf("units"));
        const plain = toSql(parse("name:x", units).expr, units, columnsOf("units"));
        if (typed.params.length === plain.params.length) expect(typed.sql).toBe(plain.sql);
      }),
      opts,
    );
  });

  it("refuses a fold name that is not a plain SQL name", () => {
    expect(() => toSql(parse("kind:tv", CATALOG).expr, CATALOG, {}, { fold: "f; DROP TABLE t" })).toThrow("not a plain SQL name");
  });

  it("folds text for the database and keeps NULL", () => {
    expect(sqlFold(null)).toBeNull();
    expect(sqlFold("Café")).toBe("cafe");
    expect(sqlFold(7)).toBe("7");
    expect(sqlFold(new TextEncoder().encode("STRASSE"))).toBe("strasse");
  });
});
