import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Integration suites drop/recreate the public schema and run 39+ migrations (each in its own fsync'd
    // transaction) inside beforeAll/beforeEach and test bodies. On Windows/WSL2 PostgreSQL — especially when two
    // processes share the same cluster — that exceeds Vitest's 10s hookTimeout and 5s testTimeout defaults.
    hookTimeout: 120_000,
    testTimeout: 120_000,
  },
});
