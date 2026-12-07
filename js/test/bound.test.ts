// @vitest-environment happy-dom
/**
 * `Bound`, the search bar driven by props that catsearch/react and catsearch/svelte share: which
 * prop changes reach the bar, and that the bar's own edits are reported and never undone by
 * props that have not caught up.
 */

import { describe, expect, it } from "vitest";

import { Schema, Vocabulary, textField } from "../src/index.ts";
import { Bound } from "../src/ui/frameworks.ts";
import type { BarProps } from "../src/ui/frameworks.ts";
// Not the harness's schemas: it reads the spec through node:url, which happy-dom's URL breaks.
import { SCHEMA } from "../examples/search-bar/catalog.ts";

const CATALOG = SCHEMA as Schema<unknown>;
const OTHER = new Schema<unknown>([textField({ name: "name", get: String })], { bare: "name" });

/** A bound bar and every text it reported, after the observer's callbacks have run. */
function made(props: Omit<BarProps<unknown>, "schema" | "onChange"> = {}): { bound: Bound<unknown>; heard: string[]; props: BarProps<unknown>; settle: () => Promise<void> } {
  const heard: string[] = [];
  const all: BarProps<unknown> = { schema: CATALOG, onChange: (text) => {
      heard.push(text);
    }, ...props };
  const bound = new Bound(document.createElement("div"), all);
  return { bound, heard, props: all, settle: () => new Promise((resolve) => setTimeout(resolve, 0)) };
}

describe("Bound", () => {
  it("starts from value and reports nothing for it", async () => {
    const { bound, heard, settle } = made({ value: "kind:tv" });
    await settle();
    expect(bound.bar.text).toBe("kind:tv");
    expect(heard).toEqual([]);
  });

  it("reports the bar's own edits once each", async () => {
    const { bound, heard, settle } = made({ value: "a" });
    bound.bar.set("ab");
    await settle();
    expect(heard).toEqual(["ab"]);
  });

  it("does not undo an edit when the props still hold the old value", async () => {
    const { bound, props, settle } = made({ value: "a" });
    bound.bar.set("ab");
    await settle();
    bound.update({ ...props, value: "a" });
    expect(bound.bar.text).toBe("ab");
  });

  it("applies a value that changed, and reports nothing for it", async () => {
    const { bound, heard, props, settle } = made({ value: "a" });
    bound.update({ ...props, value: "kind:game" });
    await settle();
    expect(bound.bar.text).toBe("kind:game");
    expect(heard).toEqual([]);
  });

  it("swaps vocabulary and rows in place, and rebuilds for any other option, keeping the text", () => {
    const { bound, props } = made({ value: "x" });
    const first = bound.bar;
    const vocabulary = new Vocabulary();
    bound.update({ ...props, vocabulary, rows: [] });
    expect(bound.bar).toBe(first);
    expect(bound.bar.vocabulary).toBe(vocabulary);
    expect(bound.bar.rows).toEqual([]);
    bound.update({ ...props, vocabulary, rows: [], ghost: true });
    expect(bound.bar).not.toBe(first);
    expect(bound.bar.text).toBe("x");
    const second = bound.bar;
    bound.update({ ...props, vocabulary, rows: [], ghost: true, schema: OTHER });
    expect(bound.bar).not.toBe(second);
    expect(bound.bar.text).toBe("x");
  });

  it("calls the latest callbacks", () => {
    const { bound, props } = made();
    const queried: string[] = [];
    bound.update({ ...props, onQuery: (_query, source) => {
      queried.push(source);
    } });
    bound.bar.set("kind:tv");
    expect(queried).toEqual(["kind:tv"]);
  });

  it("leaves nothing in the host when destroyed", () => {
    const { bound } = made({ value: "kind:tv" });
    const host = bound.bar.host;
    bound.destroy();
    expect(host.childElementCount).toBe(0);
    expect(host.className).toBe("");
    expect(() => bound.bar).toThrow("destroyed");
  });
});
