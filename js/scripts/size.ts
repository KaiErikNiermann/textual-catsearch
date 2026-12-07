/**
 * The library's cost to a page: the whole public API bundled, minified and compressed.
 *
 * Fails above the budget, so growth is a decision rather than drift. `pnpm size`.
 */

import { gzipSync } from "node:zlib";

import { build } from "esbuild";

const result = await build({
  entryPoints: [new URL("../src/index.ts", import.meta.url).pathname],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2023",
  write: false,
});
const [file] = result.outputFiles;
if (file === undefined) throw new Error("esbuild wrote nothing");
// Measured at 12.9 kB gzipped (4 kB of it Unicode tables) when the first budget (15 kB) was
// set; 15.4 kB on 2026-11-22 after all-of lists, the list-spelling reports and corrections
// (`correct`), which an app that does not import can tree-shake (`sideEffects: false`); 16.8 kB
// after the tree as JSON and outline (`toJson`, `fromJson`, `outline`: 0.9 kB, shaken the same
// way); 17.5 kB on 2026-12-07 after closed enum fields (0.2 kB), typos inside relation paths
// (0.1 kB) and corrections counted against rows (0.3 kB). The headroom is for growth that was
// chosen, not for drift.
const BUDGET_GZIP = 18_000;
const gzip = gzipSync(file.contents, { level: 9 }).length;
process.stdout.write(`minified ${file.contents.length} B, gzipped ${gzip} B (budget ${BUDGET_GZIP} B)\n`);
if (gzip > BUDGET_GZIP) process.exitCode = 1;
