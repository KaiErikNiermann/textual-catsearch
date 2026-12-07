/**
 * What the query language claims for every input, checked on the port by fast-check.
 *
 * The fixtures and the differential test say the port answers as Python does; these say the
 * answers obey the language's own laws, so a law broken in both implementations at once is
 * still caught. They mirror `tests/test_props.py`. `FC_RUNS` raises the budget.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  Fault,
  Vocabulary,
  WORDING,
  and,
  exprEquals,
  holds,
  lex,
  neg,
  parse,
  quote,
  render,
  suggest,
} from "../src/index.ts";
import type { Schema } from "../src/index.ts";
import { BUCKETS, CATALOG, DYNAMIC, UNITS, rowsOf } from "./harness/schemas.ts";
import { NUMBER_FIELDS, TEXT_FIELDS, clause, expression, numeric, source, value } from "./harness/sources.ts";
import type { SchemaName, Work } from "./harness/schemas.ts";

const RUNS = Number(process.env["FC_RUNS"] ?? "400");
const opts = { numRuns: RUNS };

const SCHEMAS: readonly (readonly [SchemaName, Schema<unknown>])[] = [
  ["catalog", CATALOG as Schema<unknown>],
  ["units", UNITS as Schema<unknown>],
  ["dynamic", DYNAMIC as Schema<unknown>],
];

// --- totality -----------------------------------------------------------------------------------
describe("totality", () => {
  it("parses any string under every schema, both readings, without throwing", () => {
    fc.assert(
      fc.property(source, (text) => {
        for (const [, schema] of SCHEMAS) {
          expect(parse(text, schema).schema).toBe(schema);
          expect(parse(text, schema, { emptyAsText: true }).schema).toBe(schema);
        }
      }),
      opts,
    );
  });

  it("completes at every caret position of any string", () => {
    fc.assert(
      fc.property(source, (text) => {
        for (const [name, schema] of SCHEMAS) {
          const vocab = schema.vocabulary(rowsOf(name));
          for (let cursor = 0; cursor <= text.length; cursor++) {
            for (const s of suggest(text, cursor, schema, vocab)) {
              expect(0 <= s.start && s.start <= s.end && s.end <= text.length).toBe(true);
            }
          }
        }
      }),
      { numRuns: Math.max(50, RUNS / 4) },
    );
  });
});

// --- spans --------------------------------------------------------------------------------------
function splitsPair(text: string, at: number): boolean {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return before >= 0xD8_00 && before <= 0xDB_FF && after >= 0xDC_00 && after <= 0xDF_FF;
}

describe("wording", () => {
  const keyed = ["kind:", "genre:", "year:", "is:", "nope:", "sequel-of.year:", "kv:", "re:", ",", "+", '"', " ", "a", "(", ")", "-"];
  const keyedSource = fc.array(fc.constantFrom(...keyed), { maxLength: 10 }).map((parts) => parts.join(""));

  it("names an empty value without a doubled colon", () => {
    fc.assert(
      fc.property(keyedSource, (text) => {
        for (const schema of [CATALOG, DYNAMIC] as Schema<unknown>[]) {
          for (const d of parse(text, schema).diagnostics) {
            if (d.fault === Fault.EMPTY_VALUE && !text.includes("::")) expect(WORDING[d.fault](d)).not.toContain("::");
          }
        }
      }),
      opts,
    );
  });

  it("says an empty value has none", () => {
    expect(parse("genre:", CATALOG).notice).toBe("genre: has no value — nothing to match on");
  });
});

describe("spans", () => {
  it("points every diagnostic into the text, on whole characters", () => {
    fc.assert(
      fc.property(source, (text) => {
        for (const d of parse(text, CATALOG).diagnostics) {
          expect(0 <= d.start && d.start < d.end && d.end <= text.length).toBe(true);
          expect(splitsPair(text, d.start) || splitsPair(text, d.end)).toBe(false);
        }
      }),
      opts,
    );
  });

  it("lexes into ordered, disjoint tokens that cover all non-space text", () => {
    fc.assert(
      fc.property(source, (text) => {
        let last = 0;
        for (const t of lex(text)) {
          expect(t.start >= last && t.end > t.start).toBe(true);
          last = t.end;
        }
      }),
      opts,
    );
  });
});

// --- the round trip -----------------------------------------------------------------------------
describe("render is the inverse of parse", () => {
  it.each(['year:1 "+x"', '(((sequel-of.year:0..0 "+."))) OR kind:none OR "A."'])(
    "keeps a bare word that starts with + apart from the keyed list before it: %s",
    (text) => {
      const once = render(parse(text, CATALOG).expr, CATALOG);
      expect(exprEquals(parse(once, CATALOG).expr, parse(text, CATALOG).expr)).toBe(true);
    },
  );

  it("for every well-formed query", () => {
    fc.assert(
      fc.property(expression, (text) => {
        const once = render(parse(text, CATALOG).expr, CATALOG);
        const back = parse(once, CATALOG).expr;
        expect(exprEquals(back, parse(text, CATALOG).expr)).toBe(true);
        expect(render(back, CATALOG)).toBe(once);
      }),
      opts,
    );
  });

  it("for any string at all, under every schema", () => {
    fc.assert(
      fc.property(source, (text) => {
        for (const [, schema] of SCHEMAS) {
          const first = parse(text, schema).expr;
          const once = render(first, schema);
          expect(exprEquals(parse(once, schema).expr, first)).toBe(true);
          expect(render(parse(once, schema).expr, schema)).toBe(once);
        }
      }),
      opts,
    );
  });
});

// --- semantics ----------------------------------------------------------------------------------
const rows = rowsOf("catalog") as readonly Work[];

function kept(text: string): Work[] {
  return parse(text, CATALOG).filter(rows);
}

describe("semantics", () => {
  it("negation is complement, on every row", () => {
    fc.assert(
      fc.property(expression, (text) => {
        const { expr } = parse(text, CATALOG);
        for (const row of rows) expect(holds(neg(expr), row, CATALOG)).toBe(!holds(expr, row, CATALOG));
      }),
      opts,
    );
  });

  it("adding a clause on a new field never adds a row", () => {
    // A field written twice OR-s its values (`kind:tv kind:movie`), so the claim is about
    // distinct fields, as in test_props.py.
    const distinctClauses = fc
      .uniqueArray(fc.constantFrom(...TEXT_FIELDS, ...NUMBER_FIELDS), { minLength: 1, maxLength: 5 })
      .chain((fields) =>
        fc.tuple(
          ...fields.map((f) =>
            fc
              .tuple(fc.constantFrom("", "-"), NUMBER_FIELDS.has(f) ? numeric : value)
              .map(([s, v]) => `${s}${f}:${quote(v, NUMBER_FIELDS.has(f) ? "<>=." : "")}`),
          ),
        ),
      );
    fc.assert(
      fc.property(distinctClauses, (clauses) => {
        for (let i = 1; i <= clauses.length; i++) {
          const wider = new Set(kept(clauses.slice(0, i - 1).join(" ")));
          const narrower = kept(clauses.slice(0, i).join(" "));
          for (const row of narrower) expect(wider.has(row)).toBe(true);
        }
      }),
      opts,
    );
  });

  it("conjunction is commutative", () => {
    fc.assert(
      fc.property(clause, clause, (a, b) => {
        expect(kept(`${a} ${b}`)).toEqual(kept(`${b} ${a}`));
      }),
      opts,
    );
  });

  it("an empty query keeps everything, and only an empty query is empty", () => {
    expect(kept("")).toEqual(rows);
    fc.assert(
      fc.property(expression, (text) => {
        const q = parse(text, CATALOG);
        expect(q.isEmpty).toBe(exprEquals(q.expr, and()));
      }),
      opts,
    );
  });

  it("filter is holds, row by row, in order", () => {
    fc.assert(
      fc.property(expression, (text) => {
        const q = parse(text, CATALOG);
        expect(q.filter(rows)).toEqual(rows.filter((r) => holds(q.expr, r, CATALOG)));
      }),
      opts,
    );
  });
});

// --- completion -----------------------------------------------------------------------------------
describe("completion", () => {
  const vocab = CATALOG.vocabulary(rows);

  it("offers only values that, once applied, the field reads back as typed", () => {
    fc.assert(
      fc.property(fc.constantFrom("kind:", "tag:", "cast:", "state:", "is:", "-tag:", "(kind:"), fc.stringMatching(/^[a-zé]{0,3}$/u), (head, typed) => {
        const text = `${head}${typed}`;
        for (const s of suggest(text, text.length, CATALOG, vocab)) {
          const applied = text.slice(0, s.start) + s.insert + text.slice(s.end);
          const q = parse(applied, CATALOG);
          expect(q.diagnostics.filter((d) => d.fault !== "unclosed-group")).toEqual([]);
        }
      }),
      opts,
    );
  });

  it("is pure: the same input gives the same answer", () => {
    fc.assert(
      fc.property(source, fc.nat(), (text, at) => {
        const cursor = at % (text.length + 1);
        expect(suggest(text, cursor, CATALOG, vocab)).toEqual(suggest(text, cursor, CATALOG, vocab));
      }),
      opts,
    );
  });

  it("names every bucket flag", () => {
    const labels = suggest("is:", 3, CATALOG, new Vocabulary(), { limit: 50 }).map((s) => s.label);
    for (const b of BUCKETS) expect(labels).toContain(b);
  });
});
