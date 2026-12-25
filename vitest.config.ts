import path from "node:path";
import { defineConfig } from "vitest/config";

// MCP server tests. Library tests live in packages/garmin-connect.
export default defineConfig({
  // As in vite.config.ts, for tests that import a view
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  esbuild: { jsx: "automatic" },
  test: {
    include: ["tests/**/*.test.ts"],
    // npm run test:worker, npm run test:local
    exclude: ["tests/worker/**", "tests/local/**"],
    environment: "node",
  },
});
