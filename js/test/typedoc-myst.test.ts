/**
 * The TypeDoc plugin that turns typedoc-plugin-markdown's heading anchors into MyST targets, so
 * the API pages' links resolve in Sphinx.
 */

import { describe, expect, it } from "vitest";

import { forMyst } from "../scripts/typedoc-myst.ts";

describe("forMyst", () => {
  it("puts a target, named for the page, before each heading that carries an anchor", () => {
    expect(forMyst("## Search bar\n\n### SearchBar {#searchbar}\n", "catsearch/ui.md")).toBe(
      "## Search bar\n\n(ts-catsearch-ui-searchbar)=\n### SearchBar\n",
    );
  });

  it("points a link within the page at the page's target", () => {
    expect(forMyst("[`Vocabulary`](#vocabulary-1)", "catsearch.md")).toBe("[`Vocabulary`](#ts-catsearch-vocabulary-1)");
  });

  it("points a link to another page at that page's target", () => {
    expect(forMyst("[`Query`](../catsearch.md#query)", "catsearch/ui.md")).toBe("[`Query`](#ts-catsearch-query)");
    expect(forMyst("[`SearchBar`](catsearch/ui.md#searchbar)", "catsearch.md")).toBe("[`SearchBar`](#ts-catsearch-ui-searchbar)");
  });

  it("makes a heading that only labels part of an entry bold text, and keeps a member's heading", () => {
    expect(forMyst("#### Returns\n\n##### Parse {#parse}\n\n###### Get Signature\n", "catsearch.md")).toBe(
      "**Returns**\n\n(ts-catsearch-parse)=\n##### Parse\n\n**Get Signature**\n",
    );
  });

  it("empties the default of a parameter that has none, in a parameter table only", () => {
    const table = "| Parameter | Type | Default value |\n| ------ | ------ | ------ |\n| `fault` | `string` | `undefined` |\n| `reason` | `string` | `\"\"` |\n";
    expect(forMyst(table, "catsearch.md")).toBe(table.replace("| `undefined` |", "| |"));
    const other = "| Property | Type |\n| ------ | ------ |\n| `lo` | `undefined` |\n";
    expect(forMyst(other, "catsearch.md")).toBe(other);
  });

  it("leaves links without an anchor, and braces that are not a heading's anchor, alone", () => {
    const text = "[guide](https://example.com/page)\n\n```ts\nconst o = {#x};\n```\n";
    expect(forMyst(text, "catsearch.md")).toBe(text);
  });
});
