/*
 * Builds the demo site for Vercel, in Vercel's Build Output format:
 * the pages as static files and the pages' backend as one function.
 *
 *   tsx scripts/buildSite.ts        writes packages/demo/.vercel/output
 */
import { cpSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { configRoute, sessionTokenRoute } from "../src/demoConfig.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}.vercel/output`;
const bundle = `${output}/bundle`;
const pages = readdirSync(root).filter((name) => name.endsWith(".html"));

rmSync(output, { recursive: true, force: true });

await build({
  root,
  configFile: false,
  logLevel: "warn",
  plugins: [react()],
  build: { outDir: `${output}/static`, rollupOptions: { input: pages.map((page) => `${root}${page}`) } },
});

// The function is one file with everything inside, so it needs no node_modules on Vercel.
await build({
  root,
  configFile: false,
  logLevel: "warn",
  ssr: { noExternal: true },
  build: { ssr: "scripts/siteFunction.ts", outDir: bundle, rollupOptions: { output: { entryFileNames: "index.mjs", codeSplitting: false } } },
});
writeFileSync(`${bundle}/.vc-config.json`, JSON.stringify({ runtime: "nodejs22.x", handler: "index.mjs", launcherType: "Nodejs", maxDuration: 30 }));

// The same function at each route's own path, so no rewrite stands between a page and its backend.
for (const route of [configRoute, sessionTokenRoute]) {
  cpSync(bundle, `${output}/functions${route}.func`, { recursive: true });
}
rmSync(bundle, { recursive: true });
// Vite names every file in /assets by its content, so a browser may keep them for good.
const routes = [
  { src: "/(.*)", headers: { "X-Content-Type-Options": "nosniff" }, continue: true },
  { src: "/assets/(.*)", headers: { "Cache-Control": "public, max-age=31536000, immutable" }, continue: true },
];
writeFileSync(`${output}/config.json`, JSON.stringify({ version: 3, routes }));
console.log(`Built ${pages.length} pages and the backend function into ${output}`);
