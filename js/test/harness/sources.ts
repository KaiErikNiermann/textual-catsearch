/**
 * The query sources fast-check draws from: any text at all (`source`), and queries well-formed
 * by construction over the catalog schema (`clause`, `expression`), whose values survive a round
 * trip. Shared by the language's properties and the drawing's.
 */

import fc from "fast-check";

import { quote } from "../../src/index.ts";
import { FLAGS } from "./schemas.ts";

/** Any UTF-16 string at all, lone surrogates included: what a paste can put in a text box. */
export const anyText = fc.string({ unit: fc.integer({ min: 0, max: 0xFF_FF }).map((n) => String.fromCharCode(n)), maxLength: 60 });
export const unicodeText = fc.string({ unit: "binary", maxLength: 60 });
export const PIECES = [
  "kind:", "year:", "took:", "status:", "http.status:", "sequel-of.", "parent.", "nope:", "is:",
  "on:", "re:", "kv:", "(", ")", "-(", " OR ", " | ", " ", "-", "!", '"', "'", ":", ",", "+", ">",
  ">=", "<", "..", "none", "tv", "5m", "2021", "@us", "=", "\t", "é", "😀", "İ", "\u{200B}",
];
export const soup = fc.array(fc.constantFrom(...PIECES), { maxLength: 14 }).map((parts) => parts.join(""));
export const source = fc.oneof(anyText, unicodeText, soup);

// Well-formed by construction, as in test_props.py: values that survive the round trip.
export const INNER = fc.string({
  unit: fc.integer({ min: 32, max: 0x2F_FF }).map((n) => String.fromCodePoint(n)).filter((c) => !'",:\t\n\r'.includes(c)),
  maxLength: 12,
});
export const EDGE = fc
  .integer({ min: 33, max: 0x2F_FF })
  .map((n) => String.fromCodePoint(n))
  .filter((c) => !'",:-!@'.includes(c) && c.trim() === c);
export const value = fc.tuple(EDGE, INNER, EDGE).map(([a, b, c]) => `${a}${b}${c}`.trim()).filter((v) => v.length > 0);
export const number = fc.integer({ min: 0, max: 9999 });
export const numeric = fc.oneof(
  number.map(String),
  fc.tuple(number, number).map(([a, b]) => `${a}..${b}`),
  fc.tuple(fc.constantFrom(">", "<", ">=", "<="), number).map(([op, n]) => `${op}${n}`),
);
export const TEXT_FIELDS = ["kind", "tag", "genre", "theme", "cast", "director", "person", "state", "platform", "name"];
export const NUMBER_FIELDS = new Set(["year", "season"]);
export const sign = fc.constantFrom("", "-", "!");
/** Any-of and all-of lists both obey the laws. */
export const joiner = fc.constantFrom(",", "+");

export const clause = fc.oneof(
  fc.tuple(sign, value).map(([s, v]) => `${s}${quote(v)}`),
  fc.tuple(sign, fc.constantFrom(...FLAGS.keys())).map(([s, f]) => `${s}is:${f}`),
  fc.tuple(sign, fc.constantFrom(...TEXT_FIELDS, ...NUMBER_FIELDS)).map(([s, f]) => `${s}${f}:none`),
  fc
    .tuple(sign, fc.constantFrom(...TEXT_FIELDS), fc.array(value, { minLength: 1, maxLength: 3 }), joiner)
    .map(([s, f, vs, j]) => `${s}${f}:${vs.map((v) => quote(v)).join(j)}`),
  fc
    .tuple(sign, fc.constantFrom(...NUMBER_FIELDS), fc.array(numeric, { minLength: 1, maxLength: 3 }), joiner)
    .map(([s, f, vs, j]) => `${s}${f}:${vs.map((v) => quote(v, "<>=.")).join(j)}`),
  fc
    .tuple(sign, fc.constantFrom("sequel-of", "prequel-of"), fc.constantFrom(...NUMBER_FIELDS), numeric)
    .map(([s, hop, f, v]) => `${s}${hop}.${f}:${quote(v, "<>=.")}`),
);

export const { expression } = fc.letrec<{ expression: string; atom: string }>((tie) => ({
  atom: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    clause,
    tie("expression").map((e) => `(${e})`),
    fc.array(fc.oneof(clause, tie("expression").map((e) => `(${e})`)), { minLength: 2, maxLength: 3 }).map((xs) => xs.join(" OR ")),
  ),
  expression: fc.array(tie("atom"), { maxLength: 4 }).map((xs) => xs.join(" ")),
}));
