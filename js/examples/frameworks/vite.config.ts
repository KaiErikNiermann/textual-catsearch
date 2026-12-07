import path from "node:path";

import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

/** The framework wrappers' example: one page per framework, the same page in each. */
export default defineConfig({
  root: import.meta.dirname,
  plugins: [tailwindcss(), svelte()],
  server: { port: 5174, strictPort: true },
  preview: { port: 4174, strictPort: true },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rolldownOptions: {
      input: { svelte: path.resolve(import.meta.dirname, "svelte.html"), react: path.resolve(import.meta.dirname, "react.html") },
    },
  },
});
