/**
 * "Did you mean" for a typo inside a relation path. Mirrors the path cases in
 * `tests/test_correct.py`: each segment is matched against what fits there, a relation before
 * a `.` and a field at the end.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { distance } from "../src/correct.ts";
import { Fault, correct, fold, parse } from "../src/index.ts";
import { CATALOG, vocabularyOf } from "./harness/schemas.ts";

const VOCAB = vocabularyOf("catalog");

function names(specs: Iterable<{ readonly name: string; readonly aliases: readonly string[] }>): string[] {
  return [...specs].flatMap((spec) => [spec.name, ...spec.aliases]);
}

const RELATIONS = names(CATALOG.relations.values());
const FIELDS = names(CATALOG.fields.values());
const LETTERS = [..."abcdefghijklmnopqrstuvwxyz-"];

describe("a typo inside a relation path", () => {
  it.each([
    ["sequal-of.year:2020", "sequel-of.year:2020", 1],
    ["sequel-of.yera:2020", "sequel-of.year:2020", 1],
    ["sequal-of.yera:2020", "sequel-of.year:2020", 2],
    ["sequal-to.prequel-of.knd:tv", "sequel-to.prequel-of.kind:tv", 2],
    ["-sequal-of.kind:tv", "-sequel-of.kind:tv", 1],
  ] as const)("puts %s right", (source, text, changes) => {
    const found = correct(source, CATALOG, VOCAB);
    expect(found?.text).toBe(text);
    expect(found?.changes.map((c) => c.reason)).toEqual(Array.from({ length: changes }, () => "field"));
  });

  it.each(["sequel-of.sequel-of:x", "sequal-of.xyzzy:1", "Mr.Robot: x"])("leaves %s alone", (source) => {
    expect(correct(source, CATALOG, VOCAB)).toBeNull();
  });

  it("changes only the segments, and holds back the path being typed", () => {
    const found = correct("sequal-of.yera:2020", CATALOG, VOCAB);
    expect(found?.spans.map(([a, b]) => found.text.slice(a, b))).toEqual(["sequel-of", "year"]);
    expect(correct("sequal-of.year:", CATALOG, VOCAB, 15)).toBeNull();
    expect(correct("sequal-of.year:2020 ", CATALOG, VOCAB, 20)?.text).toBe("sequel-of.year:2020 ");
  });

  it("puts right any path with one segment typed one edit off", () => {
    const typo = fc
      .record({
        hops: fc.array(fc.constantFrom(...RELATIONS), { minLength: 1, maxLength: 2 }),
        tail: fc.constantFrom(...FIELDS),
        pick: fc.nat(),
        at: fc.nat(),
        edit: fc.constantFrom("insert", "delete", "replace", "swap"),
        letter: fc.constantFrom(...LETTERS),
      })
      .map(({ hops, tail, pick, at, edit, letter }) => {
        const path = [...hops, tail];
        const i = pick % path.length;
        const word = path[i] ?? "";
        const k = at % word.length;
        const edited = {
          insert: word.slice(0, k) + letter + word.slice(k),
          delete: word.slice(0, k) + word.slice(k + 1),
          replace: word.slice(0, k) + letter + word.slice(k + 1),
          swap: ((j: number) => word.slice(0, j) + (word[j + 1] ?? "") + (word[j] ?? "") + word.slice(j + 2))(Math.min(k, word.length - 2)),
        }[edit];
        const last = i === path.length - 1;
        const named = last ? CATALOG.field(edited) : CATALOG.relation(edited);
        const ok = edited !== word && named === undefined && edited !== "" && !edited.startsWith("-");
        return ok ? [...path.slice(0, i), edited, ...path.slice(i + 1)].join(".") : null;
      })
      .filter((typed): typed is string => typed !== null);
    fc.assert(
      fc.property(typo, (typed) => {
        const found = correct(`${typed}:x`, CATALOG, VOCAB);
        expect(found).not.toBeNull();
        const faults = parse(found?.text ?? "", CATALOG).diagnostics.map((d) => d.fault);
        expect(faults).not.toContain(Fault.UNKNOWN_FIELD);
        expect(found?.changes.length).toBe(1);
        const changes = found?.changes ?? [];
        for (const c of changes) expect(distance(fold(typed.slice(c.start, c.end)), fold(c.insert))).toBeLessThanOrEqual(1);
      }),
      { numRuns: Number(process.env["FC_RUNS"] ?? "1000") },
    );
  });
});
