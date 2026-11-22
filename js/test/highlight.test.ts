/**
 * Highlights in the TypeScript port: the same answers as Python (the shared spec checks that),
 * here the parts only this side has: offsets in UTF-16 code units.
 */

import { describe, expect, it } from "vitest";

import { parse } from "../src/index.ts";
import { CATALOG } from "./harness/schemas.ts";

function marked(source: string, text: string): string[] {
  return parse(source, CATALOG)
    .highlights("title", text)
    .map(([a, b]) => text.slice(a, b));
}

describe("highlights", () => {
  it("marks the words found, folded as the filter folds them", () => {
    expect(marked("out", "Outer Wilds")).toEqual(["Out"]);
    expect(marked("cafe", "Café society")).toEqual(["Café"]);
    expect(marked("ss", "Straße")).toEqual(["ß"]);
    expect(marked("-out wild", "Outer Wilds")).toEqual(["Wild"]);
  });

  it("counts a character past the basic plane as the two code units it takes", () => {
    expect(parse("b", CATALOG).highlights("title", "😀b")).toEqual([[2, 3]]);
    expect(marked("😀", "a😀b")).toEqual(["😀"]);
  });
});
