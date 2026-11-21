/**
 * Lists in the TypeScript port, stated directly rather than only through the fixtures: every
 * spelling of a list is the same list, and every member of one completes against its field.
 * The same table is in tests/test_all_of.py, so the two ports are held to one answer twice.
 */

import { describe, expect, it } from "vitest";

import { Vocabulary, exprEquals, parse, suggest, vocabEntry } from "../src/index.ts";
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
