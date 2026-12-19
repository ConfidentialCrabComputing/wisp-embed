import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const zstdShim = fileURLToPath(new URL("./tests/helpers/zstdShim.cjs", import.meta.url));

export default defineConfig({
  test: {
    include: ["tests/persistence/**/*.test.ts"],
    testTimeout: 120000,
    hookTimeout: 120000,
    maxWorkers: 1,
    execArgv: ["--require", zstdShim],
  },
});
