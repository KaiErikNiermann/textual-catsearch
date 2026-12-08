/**
 * Fail unless every file the package's `exports` map names was built into `dist/`.
 *
 * svelte-package only warns when it cannot write a declaration file, so `catsearch/svelte` once
 * built without `index.d.ts` and the build still passed. Run at the end of `pnpm build`.
 */

import { existsSync, readFileSync } from "node:fs";

type Target = string | { readonly [condition: string]: Target };

/** Every path a conditional export target names. */
function paths(target: Target): string[] {
  return typeof target === "string" ? [target] : Object.values(target).flatMap((inner) => paths(inner));
}

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { exports: Record<string, Target> };
const missing = Object.entries(manifest.exports).flatMap(([entry, target]) =>
  paths(target)
    .filter((path) => !existsSync(new URL(path, root)))
    .map((path) => `${entry}: ${path}`),
);
if (missing.length > 0) {
  console.error(`exports name files the build did not write:\n  ${missing.join("\n  ")}`);
  process.exit(1);
}
console.log(`every exports path is built (${String(Object.keys(manifest.exports).length)} entries)`);
