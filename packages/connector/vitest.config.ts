import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const zstdShim = fileURLToPath(new URL("../service/tests/helpers/zstdShim.cjs", import.meta.url));

export default defineConfig({ test: { environment: "jsdom", execArgv: ["--require", zstdShim] } });
