import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/node_modules/", "**/coverage/", "**/dist/", "**/results/", ".remember/", ".orca/", "docs/"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      "no-ternary": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
);
