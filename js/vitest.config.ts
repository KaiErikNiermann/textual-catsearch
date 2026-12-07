import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Compiles catsearch/svelte's components, for the tests that render them on the server.
  plugins: [svelte()],
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 60_000,
  },
});
