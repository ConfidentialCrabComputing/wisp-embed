/*
 * Builds the demo site for Vercel, in Vercel's Build Output format:
 * the pages as static files and the pages' backend as one function.
 *
 *   tsx scripts/buildSite.ts        writes packages/demo/.vercel/output
 */
import { cpSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { configRoute, sessionTokenRoute } from "../src/demoConfig.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}.vercel/output`;
const bundle = `${output}/bundle`;
const prerendered = `${output}/prerendered`;
const pages = readdirSync(root).filter((name) => name.endsWith(".html"));

rmSync(output, { recursive: true, force: true });

// Only the production deploy is split in two: the main site serves the main page at usewisp.io/embed, the cases stay on this project's domain (src/site.ts).
if (process.env.VERCEL_ENV === "production") {
  process.env.VITE_HOME_URL = "https://usewisp.io/embed";
  process.env.VITE_CASES_ORIGIN = "https://demo.embed.usewisp.io";
}

// The built files go under /embed, with the config route: the main site passes that path on, so the main page finds them from usewisp.io/embed too.
await build({
  root,
  configFile: false,
  logLevel: "warn",
  plugins: [react()],
  build: { outDir: `${output}/static`, assetsDir: "embed/assets", rollupOptions: { input: pages.map((page) => `${root}${page}`) } },
});

// The main page's text goes into its HTML, for a reader that runs no script (a search engine, a link preview).
// The page is built once more, as a module Node can run, with the same names for its pictures, and drawn (src/home/prerender.tsx).
await build({
  root,
  configFile: false,
  logLevel: "warn",
  plugins: [react()],
  build: { ssr: "src/home/prerender.tsx", outDir: prerendered, assetsDir: "embed/assets", rollupOptions: { output: { entryFileNames: "index.mjs" } } },
});
const { html } = (await import(`${prerendered}/index.mjs`)) as { html: string };
const mainPage = `${output}/static/index.html`;
const emptyRoot = '<div id="root"></div>';
const shell = readFileSync(mainPage, "utf8");
if (!shell.includes(emptyRoot)) {
  throw new Error(`index.html has no ${emptyRoot} to draw the main page into`);
}
writeFileSync(mainPage, shell.replace(emptyRoot, () => `<div id="root">${html}</div>`));
rmSync(prerendered, { recursive: true });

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
// Vite names every built file by its content, so a browser may keep them for good.
const routes = [
  { src: "/(.*)", headers: { "X-Content-Type-Options": "nosniff" }, continue: true },
  { src: "/embed/assets/(.*)", headers: { "Cache-Control": "public, max-age=31536000, immutable" }, continue: true },
];
writeFileSync(`${output}/config.json`, JSON.stringify({ version: 3, routes }));
console.log(`Built ${pages.length} pages and the backend function into ${output}`);
