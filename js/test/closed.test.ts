/**
 * A closed enum field: its choices are the whole set, so a value outside them is reported.
 * Mirrors the closed-enum tests in `tests/test_schema.py`.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { Fault, Schema, enumField, parse, textField } from "../src/index.ts";
import type { EnumField } from "../src/index.ts";

interface Task {
  readonly title: string;
  readonly priority: string;
}

const PRIORITIES = ["low", "medium", "high"] as const;

const tasks = new Schema<Task>(
  [
    textField({ name: "title", get: (t) => t.title }),
    enumField({
      name: "priority",
      get: (t) => t.priority,
      choices: PRIORITIES,
      normalize: (v) => (v.toLowerCase() === "med" ? "medium" : v),
      closed: true,
    }),
  ],
  { bare: "title" },
);

function refused(source: string, schema: Schema<Task> = tasks): [string, string][] {
  return parse(source, schema)
    .diagnostics.filter((d) => d.fault === Fault.INVALID_VALUE)
    .map((d) => [d.text, d.reason]);
}

describe("a closed enum field", () => {
  it("names its choices for a value outside them, pointing at the value", () => {
    const query = parse("priority:urgent", tasks);
    expect(query.notice).toBe("urgent: not one of low, medium, high");
    expect(query.diagnostics.map((d) => "priority:urgent".slice(d.start, d.end))).toEqual(["urgent"]);
    expect(query.filter([{ title: "a", priority: "low" }, { title: "b", priority: "high" }])).toEqual([]);
  });

  it.each(["priority:high", "priority:HIGH", "priority:med", "priority:none", "priority:", "-priority:low"])(
    "does not refuse a choice, normalised or folded, or no value: %s",
    (source) => {
      expect(refused(source)).toEqual([]);
    },
  );

  it("names each value of a list outside the choices once", () => {
    expect(refused("priority:low,urgent,later").map(([t]) => t)).toEqual(["urgent", "later"]);
    expect(refused("priority:low+urgent").map(([t]) => t)).toEqual(["urgent"]);
    expect(refused("priority:none,urgent").map(([t]) => t)).toEqual(["urgent"]);
    expect(refused("priority:urgent,urgent").map(([t]) => t)).toEqual(["urgent"]);
  });

  it("cuts a long list of choices short", () => {
    const many = Array.from({ length: 7 }, (_, i) => `c${String(i)}`);
    const schema = new Schema<Task>(
      [textField({ name: "t", get: (t) => t.title }), enumField({ name: "p", get: (t) => t.priority, choices: many, closed: true })],
      { bare: "t" },
    );
    expect(refused("p:x", schema)).toEqual([["x", "not one of c0, c1, c2, c3, c4, …"]]);
  });

  it("is refused without choices, from the builder and as a literal", () => {
    expect(() => enumField<Task>({ name: "p", get: (t) => t.priority, closed: true })).toThrow(/closed but has no choices/u);
    const literal: EnumField<Task> = {
      kind: "enum",
      name: "p",
      get: (t) => t.priority,
      aliases: [],
      detail: "",
      choices: [],
      complete: true,
      normalize: null,
      closed: true,
    };
    expect(() => new Schema<Task>([textField({ name: "t", get: (t) => t.title }), literal], { bare: "t" })).toThrow(
      /closed but has no choices/u,
    );
  });

  it("refuses exactly the values outside the choices", () => {
    const outside = fc
      .string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz"), minLength: 1, maxLength: 6 })
      .filter((v) => ![...PRIORITIES, "med", "none"].includes(v));
    fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.constantFrom(...PRIORITIES), outside), { minLength: 1, maxLength: 5 }),
        fc.constantFrom(",", "+"),
        (values, joiner) => {
          const expected = [...new Set(values)].filter((v) => !(PRIORITIES as readonly string[]).includes(v));
          expect(refused(`priority:${values.join(joiner)}`).map(([t]) => t)).toEqual(expected);
        },
      ),
      { numRuns: Number(process.env["FC_RUNS"] ?? "300") },
    );
  });
});
