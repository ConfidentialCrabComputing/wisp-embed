import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const zstdShim = fileURLToPath(new URL("../service/tests/helpers/zstdShim.cjs", import.meta.url));

export default defineConfig({
  test: {
    environment: "jsdom",
    execArgv: ["--require", zstdShim],
    include: ["tests/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}", "scripts/buildCheck.ts"],
      exclude: ["src/main.tsx"],
      reporter: ["text", "json-summary", "lcov"],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
});
