import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const zstdShim = fileURLToPath(new URL("./tests/helpers/zstdShim.cjs", import.meta.url));

export default defineConfig({
  test: {
    testTimeout: 20000,
    maxWorkers: 2,
    execArgv: ["--require", zstdShim],
    projects: [
      { extends: true, test: { name: "node", include: ["tests/**/*.test.ts"], exclude: ["tests/browser/**", "tests/persistence/**"] } },
      { extends: true, test: { name: "dom", include: ["tests/**/*.test.tsx"], exclude: ["tests/browser/**", "tests/persistence/**"], environment: "./tests/helpers/jsdomEnvironment.ts" } },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/main.ts"],
      reporter: ["text", "json-summary"],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
