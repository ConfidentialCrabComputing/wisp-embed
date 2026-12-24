import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { isLocalPanelBase } from "@usewisp/embed-protocol/panelOrigin";

const root = fileURLToPath(new URL("..", import.meta.url));
const maxLoaderBytes = 24 * 1024;

export interface BuildTarget {
  outDir: string;
  panelBase: string;
  serviceURL: string;
  local: boolean;
}

async function filesIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

async function checkBuild(target: BuildTarget): Promise<number> {
  const loader = await readFile(join(target.outDir, "loader/widget.js"));
  const loaderBytes = gzipSync(loader).byteLength;
  if (loaderBytes > maxLoaderBytes) {
    throw new Error(`The loader is ${loaderBytes} bytes gzipped, over ${maxLoaderBytes}`);
  }
  const forbidden = [/wek_[A-Za-z0-9_-]{16,}/, /x-wisp-operator-token/, /\/v1\/(api-keys|operator|enroll)/];
  if (!target.local) {
    forbidden.push(/https?:\/\/(localhost|127\.0\.0\.1):\d/, /verification:\s*["'`]off/);
  }
  for (const file of await filesIn(target.outDir)) {
    const text = await readFile(file, "utf8");
    const found = forbidden.find((pattern) => pattern.test(text));
    if (found) {
      throw new Error(`${file} holds ${String(found)}, which a public build must not carry`);
    }
  }
  return loaderBytes;
}

/*
 * Builds the loader as one classic script and the panel as a page with
 * external scripts and styles only, so both run under a strict CSP. The
 * service and the panel host are fixed here, never chosen by a site.
 */
export async function buildWidget(target: BuildTarget): Promise<number> {
  if (target.local !== isLocalPanelBase(target.panelBase)) {
    throw new Error("A release build needs an https panel host, and a local build a localhost one");
  }
  await rm(target.outDir, { recursive: true, force: true });
  const define = { __PANEL_BASE__: JSON.stringify(target.panelBase), __SERVICE_URL__: JSON.stringify(target.serviceURL), __LOCAL_BUILD__: String(target.local) };
  const shared = { root, configFile: false as const, logLevel: "warn" as const, define };
  await build({
    ...shared,
    build: { outDir: join(target.outDir, "loader"), lib: { entry: "src/loader/main.ts", formats: ["iife"], name: "wispLoader", fileName: () => "widget.js" }, copyPublicDir: false },
  });
  await build({
    ...shared,
    plugins: [react()],
    base: "/",
    build: { outDir: join(target.outDir, "panel"), rollupOptions: { input: { panel: join(root, "panel.html"), preview: join(root, "preview.html") } }, assetsInlineLimit: 0, chunkSizeWarningLimit: 4000 },
  });
  return checkBuild(target);
}

export const outputDirectories = { local: join(root, "dist/local"), release: join(root, "dist/release") };

export const localTarget: BuildTarget = {
  outDir: outputDirectories.local,
  panelBase: process.env.PANEL_BASE_URL ?? "http://localhost:4400",
  serviceURL: process.env.SERVICE_URL ?? "http://127.0.0.1:8795",
  local: true,
};

const releaseTarget: BuildTarget = {
  outDir: outputDirectories.release,
  panelBase: process.env.PANEL_BASE_URL ?? "https://panel.usewisp.io",
  serviceURL: process.env.SERVICE_URL ?? "https://api.embed.usewisp.io",
  local: false,
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let target = releaseTarget;
  if (process.argv[2] === "local") {
    target = localTarget;
  }
  const loaderBytes = await buildWidget(target);
  process.stdout.write(`Built ${target.outDir}: the loader is ${loaderBytes} bytes gzipped\n`);
}
