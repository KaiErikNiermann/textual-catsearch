/**
 * The tree as data in the TypeScript port. The shared spec holds the outline and the JSON to
 * the Python package's answers; here, the reader's handling of trees written by hand.
 */

import { describe, expect, it } from "vitest";

import { and, fromJson, numRange, or, outline, parse, term, toJson } from "../src/index.ts";
import { CATALOG } from "./harness/schemas.ts";

describe("toJson and fromJson", () => {
  it("read back to the same tree, through JSON text", () => {
    for (const source of ["out -kind:game (year:2020.. OR genre:none)", "-(a OR b) tag:a+b", ""]) {
      const { expr } = parse(source, CATALOG);
      const text = JSON.stringify(toJson(expr));
      expect(fromJson(JSON.parse(text))).toEqual(expr);
    }
  });

  it("write a bound JSON has no number for as a string", () => {
    const took = term("took", { ranges: [numRange({ lo: Infinity }), numRange({ hi: NaN })] });
    const data = toJson(took);
    expect(data.kind === "term" && data.ranges.map((r) => [r.lo, r.hi])).toEqual([
      ["inf", null],
      [null, "nan"],
    ]);
    expect(fromJson(data)).toEqual(took);
  });

  it("let a hand-written tree leave out its defaults", () => {
    expect(fromJson({ kind: "or", parts: [{ kind: "term", field: "kind", values: ["tv"] }] })).toEqual(
      or([term("kind", { values: ["tv"] })]),
    );
    expect(fromJson({ kind: "and" })).toEqual(and());
  });

  it("say where data is not a tree", () => {
    expect(() => fromJson([])).toThrow("expr: expected an object");
    expect(() => fromJson({ kind: "xor" })).toThrow("expr.kind: expected term, and, or or not");
    expect(() => fromJson({ kind: "and", parts: [{ kind: "term", field: "a", values: [1] }] })).toThrow("expr.parts[0].values");
    expect(() => fromJson({ kind: "not" })).toThrow("expr.inner: expected an object, got nothing");
  });
});

describe("outline", () => {
  it("draws one node a line", () => {
    expect(outline(parse("-(a OR b) year:<2020", CATALOG).expr)).toBe(
      ["and", "├─ not", "│  └─ and", "│     └─ or", '│        ├─ term name "a"', '│        └─ term name "b"', '└─ term year "<2020" (-∞, 2019]'].join("\n"),
    );
  });
});
