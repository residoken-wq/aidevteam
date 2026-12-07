import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// SWC is needed so decorator metadata is emitted for NestJS dependency injection in tests.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Integration suites recreate the schema, run 39+ migrations, seed data, and boot one or more NestJS apps in
    // beforeAll; on Windows/WSL2 PostgreSQL (and under concurrent cluster runs) that exceeds 30s. Keep tests resilient
    // to local DB latency jitter as well (several concurrent-claim tests take >4s against the 5s default).
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
  plugins: [swc.vite({ module: { type: "es6" } })],
});
