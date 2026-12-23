import { defineConfig } from "vitest/config";

// The built command (dist/index.js) over stdio, on its own and next to the
// self-hosted Worker. TEST_NODE names another Node.js to run the command with.
export default defineConfig({
  test: {
    include: ["tests/local/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
