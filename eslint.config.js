import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["packages/connector/wordpress/wisp-embed/assets/**", "packages/connector/prestashop/wispembed/assets/**", "**/node_modules/", "packages/docs/build/", "packages/docs/.docusaurus/", "**/coverage/", "**/dist/", "**/.local/", "**/results/", ".remember/", ".orca/", "docs/", "packages/service/tests/helpers/zstdShim.cjs"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      "no-ternary": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-restricted-imports": ["error", { patterns: [{ group: ["*wisp-agent*"], message: "Wisp Embed imports nothing from the Runtime." }] }],
    },
  },
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: { console: "readonly", process: "readonly", URL: "readonly" } },
  },
  {
    files: ["packages/protocol/**/*.ts", "packages/sdk/**/*.ts"],
    ignores: ["packages/sdk/tests/browser/attestationServers.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["*wisp-agent*"], message: "Wisp Embed imports nothing from the Runtime." },
            { group: ["node:*"], message: "The protocol and the SDK run in browsers." },
            { group: ["react", "react/*", "react-dom", "react-dom/*"], message: "The core SDK stays framework-free; React bindings live in @usewisp/embed-react." },
          ],
        },
      ],
    },
  },
);
