/**
 * `QueryPieces` in both frameworks, rendered on the server and read back by an HTML parser: the
 * text it draws is the query's, and its elements and class names are the spans `paint()` gives.
 */

import { parseFragment } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";
import fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { render } from "svelte/server";
import { describe, expect, it } from "vitest";

import type { Schema } from "../src/index.ts";
import { QueryPieces as ReactPieces } from "../src/react/index.ts";
import { QueryPieces as SveltePieces } from "../src/svelte/index.ts";
import { querySpans } from "../src/ui/frameworks.ts";
import type { PiecesOptions } from "../src/ui/frameworks.ts";
import type { Highlight, SearchBarClasses, Span } from "../src/ui/index.ts";
import { CATALOG, DYNAMIC, UNITS } from "./harness/schemas.ts";
import { expression, source } from "./harness/sources.ts";

const opts = { numRuns: Number(process.env["FC_RUNS"] ?? 400) };

/** An element by its class and whether it is excluded, or a run of text. */
type Drawn = string | { readonly className: string; readonly excluded: boolean; readonly children: readonly Drawn[] };

/** Adjacent texts joined and empty ones dropped: how a parser reads them back. */
function joined(items: readonly Drawn[]): Drawn[] {
  const out: Drawn[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (typeof item === "string" && typeof last === "string") out[out.length - 1] = last + item;
    else if (item !== "") out.push(item);
  }
  return out;
}

/** Text as HTML parsing leaves it: CR and CRLF become LF, and a NUL is dropped. */
function asParsed(text: string): string {
  return text.replaceAll(/\r\n?/gu, "\n").replaceAll("\0", "");
}

/** What a span should read back as, its text as HTML's reading of it, not the frameworks'. */
// eslint-disable-next-line sonarjs/function-return-type -- a run of text, or an element: the two kinds `Drawn` has.
function expected(span: Span): Drawn {
  switch (span.kind) {
    case "text": {
      return asParsed(span.text);
    }
    case "span": {
      return { className: span.className, excluded: false, children: joined([asParsed(span.text)]) };
    }
    case "chip": {
      return { className: span.className, excluded: span.excluded, children: joined(span.children.map((child) => expected(child))) };
    }
  }
}

function read(node: DefaultTreeAdapterTypes.ChildNode): Drawn[] {
  if (node.nodeName === "#text") return [(node as DefaultTreeAdapterTypes.TextNode).value];
  if (!("tagName" in node)) return []; // the frameworks' comments
  const attribute = (name: string): string | undefined => node.attrs.find((a) => a.name === name)?.value;
  return [{ className: attribute("class") ?? "", excluded: attribute("data-excluded") !== undefined, children: joined(node.childNodes.flatMap((child) => read(child))) }];
}

/** The one element the markup holds, read back. */
function readBack(markup: string): Drawn {
  const drawn = joined(parseFragment(markup).childNodes.flatMap((node) => read(node)));
  expect(drawn).toHaveLength(1);
  return drawn[0] ?? "";
}

interface Props {
  readonly text: string;
  readonly schema: Schema<unknown>;
  readonly classes?: Partial<SearchBarClasses>;
  readonly highlight?: Highlight;
  readonly className?: string;
}

const RENDERERS: readonly (readonly [string, (props: Props) => string])[] = [
  ["react", (props) => renderToStaticMarkup(createElement(ReactPieces, props))],
  ["svelte", (props) => render(SveltePieces, { props }).body],
];

const SCHEMAS = [CATALOG, UNITS, DYNAMIC] as Schema<unknown>[];
const highlight = fc.record({ keys: fc.boolean(), terms: fc.boolean(), connectives: fc.boolean(), grouping: fc.boolean(), freeText: fc.boolean(), diagnostics: fc.boolean() }, { requiredKeys: [] });
// Class names a page could give, the quote and ampersand included, to see them escaped.
const classes = fc.dictionary(fc.constantFrom("term", "termKey", "value", "key", "mark", "free"), fc.constantFrom("x", "a b", 'q"&', "cs-term"), { maxKeys: 3 });

describe.each(RENDERERS)("QueryPieces in %s", (_name, rendered) => {
  it("draws the query's text, with paint()'s pieces and class names", () => {
    fc.assert(
      fc.property(fc.oneof(source, expression), fc.constantFrom(...SCHEMAS), highlight, classes, (text, schema, h, c) => {
        const options: PiecesOptions = { highlight: h, classes: c };
        const markup = rendered({ text, schema, highlight: h, classes: c });
        expect(readBack(markup)).toEqual({ className: "cs-pieces", excluded: false, children: joined(querySpans(text, schema, options).map((span) => expected(span))) });
      }),
      opts,
    );
  });

  it("draws a term as a chip and marks a slip", () => {
    expect(readBack(rendered({ text: '-genre:drama nope:x kind:"', schema: CATALOG as Schema<unknown>, className: "q" }))).toMatchObject({
      className: "q",
      children: [
        { className: "cs-term", excluded: true, children: [{ className: "cs-term-sign" }, { className: "cs-term-key" }, { className: "cs-value" }] },
        " ",
        // An unknown field: its key is what is marked.
        { className: "cs-mark", children: ["nope"] },
        ":x ",
        { className: "cs-key cs-mark", children: ["kind:"] },
        { className: "cs-mark", children: ['"'] },
      ],
    });
  });
});
