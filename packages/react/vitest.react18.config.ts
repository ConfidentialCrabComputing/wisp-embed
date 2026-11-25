import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.js";

const runtime = (name: string) => fileURLToPath(new URL(`./react18/node_modules/${name}`, import.meta.url));

export default mergeConfig(
  base,
  defineConfig({
    resolve: {
      alias: [
        { find: /^react$/, replacement: runtime("react") },
        { find: /^react\/(.*)$/, replacement: `${runtime("react")}/$1` },
        { find: /^react-dom$/, replacement: runtime("react-dom") },
        { find: /^react-dom\/(.*)$/, replacement: `${runtime("react-dom")}/$1` },
        { find: /^@testing-library\/react$/, replacement: runtime("@testing-library/react") },
      ],
    },
  }),
);
