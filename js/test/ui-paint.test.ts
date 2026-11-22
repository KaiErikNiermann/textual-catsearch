/**
 * The search bar's painter: what it draws for a text, with no DOM. Each case states the pieces
 * as `kind:text` so a failure shows the whole drawing.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Fault, diagnostic, parse } from "../src/index.ts";
import { paint, settled, typedValue } from "../src/ui/index.ts";
import type { Piece } from "../src/ui/index.ts";
import { CATALOG, DYNAMIC } from "./harness/schemas.ts";

function drawn(text: string, editing: number | null = null, marks: readonly (readonly [number, number])[] = []): string[] {
  return paint(text, CATALOG, { editing, marks }).map((p) => `${p.kind}${p.marked ? "!" : ""}:${p.text}`);
}

const LISTS = 'genre:drama, comedy cast:"Ada", "Grace"';

function terms(): Piece[] {
  return paint(LISTS, CATALOG).filter((p) => p.kind === "term");
}

describe("paint", () => {
  it("draws a finished clause as one term and words as free text", () => {
    expect(drawn("kind:movie dune")).toEqual(["term:kind:movie", "plain: ", "free:dune"]);
  });

  it("keeps the clause being typed open: its key, then its value as plain text", () => {
    expect(drawn("kind:mov", 8)).toEqual(["key:kind:", "plain:mov"]);
    expect(drawn("kind:movie dune", 15)).toEqual(["term:kind:movie", "plain: ", "free:dune"]);
  });

  it("joins a comma list across the space after its comma into one term", () => {
    const [term] = terms().slice(0, 1);
    expect(term?.text).toBe("genre:drama, comedy");
    expect(term?.kind === "term" ? term.values : []).toEqual([
      { kind: "value", text: "drama" },
      { kind: "separator", text: ", " },
      { kind: "value", text: "comedy" },
    ]);
    expect(terms().map((t) => t.text)).toEqual(["genre:drama, comedy", 'cast:"Ada", "Grace"']);
  });

  it("draws an all-of list as one term, its + between the values", () => {
    const [term] = paint("genre:drama+comedy", CATALOG);
    expect(term?.kind === "term" ? term.values : []).toEqual([
      { kind: "value", text: "drama" },
      { kind: "separator", text: "+" },
      { kind: "value", text: "comedy" },
    ]);
  });

  it("keeps + inside the value of a field that spells its values with it", () => {
    const [term] = paint("re:a+b,c", DYNAMIC);
    expect(term?.kind === "term" ? term.values : []).toEqual([
      { kind: "value", text: "a+b" },
      { kind: "separator", text: "," },
      { kind: "value", text: "c" },
    ]);
  });

  it("keeps a list open while the caret is in the space after its comma", () => {
    expect(drawn("genre:drama, ", 13)).toEqual(["key:genre:", "plain:drama,", "plain: "]);
  });

  it("draws brackets and connectives apart from the terms they hold, and a clause's sign in its chip", () => {
    expect(drawn("(kind:tv OR -genre:drama) !is:watched -(kind:tv)")).toEqual([
      "group:(",
      "term:kind:tv",
      "plain: ",
      "connective:OR",
      "plain: ",
      "term:-genre:drama",
      "group:)",
      "plain: ",
      "term:!is:watched",
      "plain: ",
      "sign:-",
      "group:(",
      "term:kind:tv",
      "group:)",
    ]);
  });

  it("says how long a term's sign is, and where its key ends counting the sign", () => {
    const [term] = paint("-genre:drama", CATALOG);
    expect(term?.kind === "term" ? [term.start, term.sign, term.text.slice(term.sign, term.key)] : []).toEqual([0, 1, "genre:"]);
  });

  it("keeps a sign apart while its clause is still being typed", () => {
    expect(drawn("-genre:dra", 10)).toEqual(["sign:-", "key:genre:", "plain:dra"]);
  });

  it("draws the bare field's own key as a key", () => {
    expect(drawn("name:dune")).toEqual(["term:name:dune"]);
  });

  it("leaves a key the schema does not know, and a quoted key, as free text", () => {
    expect(drawn("nope:x")).toEqual(["free:nope:x"]);
    expect(drawn('"kind:tv"')).toEqual(['free:"kind:tv"']);
  });

  it("does not attach a value the parser found fault with", () => {
    expect(drawn("year:abc")).toEqual(["key:year:", "plain:abc"]);
  });

  it("keeps a ) that closes no group, and one inside an open quote, as text", () => {
    expect(drawn("dune)")).toEqual(["free:dune)"]);
    expect(drawn('(name:"a)')).toEqual(["group:(", "key:name:", 'plain:"a)']);
  });

  it("cuts pieces at the edges of a mark", () => {
    expect(drawn("nope:x dune", null, [[0, 6]])).toEqual(["free!:nope:x", "plain: ", "free:dune"]);
    expect(drawn("abcdef", null, [[2, 4]])).toEqual(["free:ab", "free!:cd", "free:ef"]);
  });

  it("covers the text exactly, in order, for any input", () => {
    fc.assert(
      fc.property(fc.string({ unit: fc.constantFrom(..."kind:tv genre:a,b (OR) -!\" year:1..2 x") }), fc.option(fc.nat()), (text, caret) => {
        const pieces = paint(text, CATALOG, { editing: caret === null ? null : caret % (text.length + 1) });
        expect(pieces.map((p) => p.text).join("")).toBe(text);
        let at = 0;
        for (const piece of pieces) {
          expect(piece.start).toBe(at);
          expect(piece.end - piece.start).toBe(piece.text.length);
          at = piece.end;
        }
      }),
    );
  });
});

/** A diagnostic over `[0, end)`; settling only looks at where it ends and its fault. */
function d(fault: Fault, end: number): ReturnType<typeof diagnostic> {
  return diagnostic(fault, "", 0, end);
}

/** Every way to write a two-value list: quoted or not, `,` or `+`, spaces either side. */
const FIRSTS = ["drama", '"drama"', '"sci fi"', '"a,b"', '"a+b"'];
const SECONDS = ["x", '"x"', '"y z"'];
const SEPARATORS = [",", "+"];
const SPACINGS = [
  ["", ""],
  ["", " "],
  [" ", ""],
  [" ", " "],
  ["", "  "],
] as const;
const WRAPS = [
  ["", ""],
  ["-", ""],
  ["(", ")"],
  ["-(", ")"],
] as const;
const MATRIX = FIRSTS.flatMap((first) =>
  SECONDS.flatMap((second) =>
    SEPARATORS.flatMap((sep) => SPACINGS.flatMap(([before, after]) => WRAPS.map(([open, close]) => ({ first, second, sep, before, after, open, close })))),
  ),
);

describe("a list draws as one chip however it is written", () => {
  it.each(MATRIX)("$open genre: $first [$before] $sep [$after] $second $close", ({ first, second, sep, before, after, open, close }) => {
    const clause = `genre:${first}${before}${sep}${after}${second}`;
    const text = `${open}${clause}${close} dune`;
    const terms = paint(text, CATALOG).filter((p) => p.kind === "term");
    // A sign right before the clause is drawn in its chip; one before a bracket is not.
    const sign = open === "-" ? "-" : "";
    expect(terms.map((t) => t.text)).toEqual([`${sign}${clause}`]);
    const [term] = terms;
    expect(term?.kind === "term" ? term.values : []).toEqual([
      { kind: "value", text: first },
      { kind: "separator", text: `${before}${sep}${after}` },
      { kind: "value", text: second },
    ]);
  });

  it.each(MATRIX.filter((m) => m.open === ""))("keeps genre: $first [$before] $sep [$after] $second open while the caret is in it", ({ first, second, sep, before, after }) => {
    const clause = `genre:${first}${before}${sep}${after}${second}`;
    for (const caret of [6, 6 + first.length, clause.length]) {
      expect(paint(clause, CATALOG, { editing: caret }).filter((p) => p.kind === "term")).toEqual([]);
    }
  });
});

describe("settled", () => {
  it("leaves out a span ending at the caret and what is still open at the end", () => {
    expect(settled([d(Fault.EMPTY_VALUE, 5)], 5, 5)).toEqual([]);
    expect(settled([d(Fault.UNCLOSED_QUOTE, 3)], 4, 4)).toEqual([]);
  });

  it("holds back a list's empty last item while the caret waits after it, and no other", () => {
    for (const [text, held] of [
      ["genre:a,", true],
      ["genre:a, ", true],
      ["genre:a +  ", true],
      ["genre:a,,b ", false],
      ["genre:,a ", false],
    ] as const) {
      const { diagnostics } = parse(text, CATALOG);
      expect(diagnostics.map((x) => x.fault)).toEqual([Fault.EMPTY_ITEM]);
      expect(settled(diagnostics, text.length, text.length, text), text).toHaveLength(held ? 0 : 1);
      // Once nobody is typing, it is marked whatever it is.
      expect(settled(diagnostics, text.length + 1, text.length, text)).toHaveLength(1);
    }
  });

  it("keeps everything once nobody is typing", () => {
    const text = "kind: (x";
    const all = parse(text, CATALOG).diagnostics;
    expect(all.length).toBeGreaterThan(0);
    expect(settled(all, text.length + 1, text.length)).toEqual(all);
  });
});

describe("typedValue", () => {
  it.each([
    ["format:", ""],
    ["genre:drama,", ""],
    ["genre:drama, ", ""],
    ["genre:drama+", ""],
    ["genre:drama+co", "co"],
    ['cast:"', ""],
    ["kind:m", "m"],
    ['cast:"le gu', "le gu"],
    ['cast:"a:b", c', "c"],
  ])("%s -> %j", (token, expected) => {
    expect(typedValue(token)).toBe(expected);
  });
});
