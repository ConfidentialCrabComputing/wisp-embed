import { cp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
export const officeOutput = join(root, "dist/office");
const extensions = [join(root, "wordpress/wisp-embed"), join(root, "prestashop/wispembed")];

/*
 * Builds one browser entry as one classic script, without a loader, so that
 * a back office adds a single file. Without verification: "off" the script
 * accepts only the attested service.
 */
async function buildEntry(entry: string, name: string, outDir: string, local: boolean, empty = true): Promise<void> {
  let verification = "undefined";
  if (local) {
    verification = JSON.stringify("off");
  }
  await build({
    root,
    configFile: false,
    logLevel: "warn",
    plugins: [react()],
    define: { "process.env.NODE_ENV": JSON.stringify("production"), __VERIFICATION__: verification },
    build: { outDir, emptyOutDir: empty, lib: { entry, formats: ["iife"], name: "wispOffice", fileName: () => `${name}.js`, cssFileName: name }, chunkSizeWarningLimit: 4000 },
  });
}

export async function buildOffice(): Promise<string> {
  await buildEntry("src/office/main.tsx", "office", officeOutput, true);
  await buildEntry("src/site/site.ts", "site", officeOutput, true, false);
  return officeOutput;
}

/** Puts the PHP that every platform shares in one extension, which has to hold all of its files. */
async function copyShared(extension: string): Promise<void> {
  await cp(join(root, "php"), join(extension, "shared"), { recursive: true });
}

/** Builds the scripts of the WordPress extension and of the PrestaShop module. local accepts a service without attestation, for this machine only. */
export async function buildExtension(local: boolean): Promise<void> {
  const built = join(root, "dist/extension");
  await buildEntry("src/wordpress/main.tsx", "staff", built, local);
  await buildEntry("src/site/site.ts", "site", built, local, false);
  for (const extension of extensions) {
    await cp(built, join(extension, "assets"), { recursive: true });
    await copyShared(extension);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await Promise.all([buildOffice(), buildExtension(process.argv[2] === "local")]);
}
