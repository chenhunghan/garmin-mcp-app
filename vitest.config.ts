import { defineConfig } from "vitest/config";

// MCP server tests. Library tests live in packages/garmin-connect.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // npm run test:worker, npm run test:local
    exclude: ["tests/worker/**", "tests/local/**"],
    environment: "node",
  },
});
