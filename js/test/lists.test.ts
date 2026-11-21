/**
 * Lists in the TypeScript port, stated directly rather than only through the fixtures: every
 * spelling of a list is the same list, and every member of one completes against its field.
 * The same table is in tests/test_all_of.py, so the two ports are held to one answer twice.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Vocabulary, exprEquals, parse, render, suggest, vocabEntry } from "../src/index.ts";
import { paint, settled } from "../src/ui/index.ts";
import { CATALOG } from "./harness/schemas.ts";

const VOCAB = new Vocabulary({ genre: [vocabEntry("horror", 3), vocabEntry("thriller", 2), vocabEntry("drama", 1)] });

describe("every spelling of a list is the same list", () => {
  const firsts = ["drama", '"drama"', '"sci fi"', '"a,b"', '"a+b"'];
  const seconds = ["x", '"x"', '"y z"'];
  const spacings = [["", ""], ["", " "], [" ", ""], [" ", " "], ["", "  "]] as const;
  for (const sep of [",", "+"]) {
    for (const first of firsts) {
      for (const second of seconds) {
        for (const [before, after] of spacings) {
          const spaced = `genre:${first}${before}${sep}${after}${second}`;
          it(spaced, () => {
            const query = parse(spaced, CATALOG);
            expect(exprEquals(query.expr, parse(`genre:${first}${sep}${second}`, CATALOG).expr)).toBe(true);
            expect(query.terms).toHaveLength(1);
            expect(query.diagnostics).toEqual([]);
          });
        }
      }
    }
  }
});

describe("every member of a list completes against its field", () => {
  it.each([
    ["genre:hor+thriller", 9, ["genre:horror+thriller"]],
    ["genre:hor,thriller", 9, ["genre:horror,thriller"]],
    ["genre:hor + thriller", 9, ["genre:horror + thriller"]],
    ['genre:"hor"+"thriller"', 10, ['genre:horror+"thriller"']],
    ["genre:horror+th+drama", 15, ["genre:horror+thriller+drama"]],
    ["genre:horror , th , drama", 17, ["genre:horror , thriller , drama"]],
    ["genre:horror+thr", 16, ["genre:horror+thriller"]],
    ["genre:horror + thr", 18, ["genre:horror + thriller"]],
    ['genre:horror+"thr', 17, ["genre:horror+thriller"]],
    ["genre:horror+", 13, ["genre:horror+thriller", "genre:horror+drama"]],
    ["genre:horror + ", 15, ["genre:horror + thriller", "genre:horror + drama"]],
  ] as const)("%s at %i", (source, caret, inserts) => {
    expect(suggest(source, caret, CATALOG, VOCAB).map((s) => s.insert)).toEqual(inserts);
  });
});

/** Every odd spelling, its reading, and what it must report: the table in tests/test_all_of.py. */
const ODD: readonly (readonly [string, string, readonly string[]])[] = [
  ['genre:"a""b"', 'genre:"a""b"', []],
  ['genre:"a" "b"', "genre:a b", []],
  ["genre:a,b c", "genre:a,b c", []],
  ['genre:"none"+a', 'genre:"none"+a', []],
  ["genre:a,", "genre:a", ["empty-item"]],
  ["genre:a+", "genre:a", ["empty-item"]],
  ["genre:,a", "genre:a", ["empty-item"]],
  ["genre:+a", "genre:a", ["empty-item"]],
  ["genre:a,,b", "genre:a,b", ["empty-item"]],
  ["genre:a++b", "genre:a+b", ["empty-item"]],
  ['genre:a,""', "genre:a", ["empty-item"]],
  ['genre:a," "', "genre:a", ["empty-item"]],
  ["genre:a , , b", "genre:a,b", ["empty-item"]],
  ["genre:a + + b", "genre:a+b", ["empty-item"]],
  ["genre:a ++ b", "genre:a+b", ["empty-item"]],
  ["genre:a, kind:tv", "genre:a kind:tv", ["empty-item"]],
  ["genre:a + -b", "genre:a -b", ["empty-item"]],
  ["(genre:a,)", "(genre:a)", ["empty-item"]],
  ["year:2020+", "year:2020", ["empty-item"]],
  ["genre:none,", "genre:none", ["empty-item"]],
  ["genre:,", "", ["empty-value"]],
  ["genre:+", "", ["empty-value"]],
  ['genre:""', "", ["empty-value"]],
  ["genre: a", "a", ["empty-value"]],
  ['genre:"a"b', "genre:ab", ["partly-quoted"]],
  ['genre:a"b"c', "genre:abc", ["partly-quoted"]],
  ['genre:a""b', "genre:ab", ["partly-quoted"]],
  ["genre:a+,b", 'genre:"a+",b', ["mixed-list"]],
  ["genre:a,b+c", 'genre:a,"b+c"', ["mixed-list"]],
  ["genre:a+b,", 'genre:"a+b"', ["empty-item", "mixed-list"]],
  ['genre:"a,b', 'genre:"a,b"', ["unclosed-quote"]],
  ["genre:a|b", 'genre:"a|b"', ["reserved"]],
  ["genre:a OR", "genre:a", ["dangling-or"]],
  ["genre:none+a", "genre:none+a", ["none-and-value"]],
  ["year:2020+soon", "year:2020+soon", ["not-a-number"]],
];

describe("an odd spelling is read as meant, or said", () => {
  it.each(ODD)("%s", (source, reading, faults) => {
    const query = parse(source, CATALOG);
    expect(render(query.expr, CATALOG)).toBe(reading);
    expect(new Set<string>(query.diagnostics.map((d) => d.fault))).toEqual(new Set(faults));
  });

  it.each(ODD)("the bar never draws %s as a chip over what it reports, and marks all of it", (source) => {
    const { diagnostics } = parse(source, CATALOG);
    const marks = settled(diagnostics, source.length + 1, source.length, source).map((d) => [d.start, d.end] as const);
    const pieces = paint(source, CATALOG, { diagnostics, marks });
    for (const d of diagnostics) {
      expect(pieces.some((p) => p.kind === "term" && p.start < d.end && d.start < p.end)).toBe(false);
      if (d.end > d.start) expect(pieces.some((p) => p.marked && p.start < d.end && d.start < p.end)).toBe(true);
    }
  });
});

// The generated property, with its own model: tests/test_all_of.py has the same one.
const ITEMS = ["a", '"b"', '"c d"', "", " ", '""', '" "', '"e,f"', '"g+h"', 'x"y"z'];
const JOINS = [",", "+", ", ", " + ", " ,", "+ ", ",,", "++", ", ,", "+ +"];

function cut(raw: string, seps: string): string[] {
  const items: string[] = [];
  let current = "";
  let quoted = false;
  for (const ch of raw) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && seps.includes(ch)) {
      items.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  return [...items, current];
}

function whole(item: string): boolean {
  return item.startsWith('"') && item.endsWith('"') && item.split('"').length === 3;
}

function expected(raw: string): { faults: Set<string>; values: string[]; every: boolean } {
  const unquoted = raw
    .split('"')
    .filter((_, i) => i % 2 === 0)
    .join("");
  const comma = unquoted.includes(",");
  const plus = unquoted.includes("+");
  const items = cut(raw, comma ? "," : "+").map((item) => item.trim());
  const bare = items.map((item) => item.replaceAll('"', "").trim());
  const faults = new Set<string>();
  if (comma && plus) faults.add("mixed-list");
  if (!bare.some(Boolean)) faults.add("empty-value");
  else if (!bare.every(Boolean)) faults.add("empty-item");
  if (items.some((item, i) => item.includes('"') && bare[i] !== "" && !whole(item))) faults.add("partly-quoted");
  return { faults, values: bare.filter(Boolean), every: plus && !comma };
}

describe("no spelling of a list changes it silently", () => {
  it("means what its items say, or reports why not", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom(...ITEMS), { minLength: 1, maxLength: 4 }),
        fc.array(fc.constantFrom(...JOINS), { minLength: 3, maxLength: 3 }),
        fc.constantFrom("", ",", "+", ", "),
        fc.constantFrom("", ",", "+", " ,", " +"),
        (items, joins, lead, tail) => {
          const raw = `${lead}${items.map((item, i) => (i < items.length - 1 ? item + (joins[i % joins.length] ?? ",") : item)).join("")}${tail}`;
          const model = expected(raw);
          const query = parse(`genre:${raw}`, CATALOG);
          const found = new Set<string>(query.diagnostics.map((d) => d.fault));
          for (const f of model.faults) expect(found, `genre:${raw}`).toContain(f);
          if (model.faults.size > 0) {
            return;
          }

          expect([...found]).toEqual([]);
          expect(query.terms.map((t) => [t.field, [...t.values], t.every])).toEqual([["genre", model.values, model.every && model.values.length > 1]]);
        },
      ),
      { numRuns: Number(process.env["FC_RUNS"] ?? 2000) },
    );
  });
});
