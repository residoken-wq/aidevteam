import { defineConfig } from "vitest/config";

export default defineConfig({
  // Next.js keeps tsconfig "jsx": "preserve"; tests compile JSX themselves (React 19 automatic runtime).
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["lib/**/*.test.ts", "app/**/*.test.ts"],
    environment: "node",
  },
});
