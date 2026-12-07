/**
 * The library's cost to a page: the whole public API bundled, minified and compressed.
 *
 * Fails above the budget, so growth is a decision rather than drift. `pnpm size`.
 */

import { gzipSync } from "node:zlib";

import { build } from "esbuild";

/** The bundle of `entry`'s exports: its size minified, and gzipped at level 9. */
async function measured(entry: string): Promise<{ readonly minified: number; readonly gzip: number }> {
  const src = new URL("../src/", import.meta.url).pathname;
  const result = await build({
    stdin: { contents: entry, resolveDir: src, loader: "ts" },
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2023",
    write: false,
  });
  const [file] = result.outputFiles;
  if (file === undefined) throw new Error("esbuild wrote nothing");
  return { minified: file.contents.length, gzip: gzipSync(file.contents, { level: 9 }).length };
}

// The language, `catsearch`: measured at 12.9 kB gzipped (4 kB of it Unicode tables) when the
// first budget (15 kB) was set; 15.4 kB on 2026-11-22 after all-of lists, the list-spelling
// reports and corrections (`correct`), which an app that does not import can tree-shake
// (`sideEffects: false`); 16.8 kB after the tree as JSON and outline (`toJson`, `fromJson`,
// `outline`: 0.9 kB, shaken the same way); 17.5 kB on 2026-12-07 after closed enum fields
// (0.2 kB), typos inside relation paths (0.1 kB) and corrections counted against rows (0.3 kB).
// With `catsearch/sql`, which a page that only filters never imports: 19.1 kB on 2026-12-08.
// The headroom is for growth that was chosen, not for drift.
const BUDGETS: readonly (readonly [string, string, number])[] = [
  ["catsearch", 'export * from "./index.ts";', 18_000],
  ["catsearch + catsearch/sql", 'export * from "./index.ts"; export * from "./sql.ts";', 19_500],
  // The search bar with the language it draws, as a page that uses it loads them: 22.7 kB on
  // 2026-12-08, before the framework wrappers (catsearch/svelte, catsearch/react), which must
  // leave it as it is.
  ["catsearch + catsearch/ui", 'export * from "./index.ts"; export * from "./ui/index.ts";', 23_000],
];
for (const [name, entry, budget] of BUDGETS) {
  const { minified, gzip } = await measured(entry);
  process.stdout.write(`${name}: minified ${minified} B, gzipped ${gzip} B (budget ${budget} B)\n`);
  if (gzip > budget) process.exitCode = 1;
}
