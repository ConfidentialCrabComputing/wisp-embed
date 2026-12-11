import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const packages = ["protocol", "sdk", "react", "server"];
const root = fileURLToPath(new URL("../", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "wisp-embed-pack-"));
const tarballs = join(work, "tarballs");
mkdirSync(tarballs);
const failures = [];
const tarballPaths = [];
const specifiers = [];

function tarEntries(file) {
  return execFileSync("tar", ["-tzf", file], { encoding: "utf8" }).split("\n").filter(Boolean);
}

function tarFile(file, entry) {
  return execFileSync("tar", ["-xzOf", file, entry], { encoding: "utf8" });
}

for (const name of packages) {
  const packageDir = join(root, "packages", name);
  const source = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  execFileSync("pnpm", ["pack", "--pack-destination", tarballs], { cwd: packageDir, stdio: "ignore" });
  const file = join(tarballs, `${source.name.replace("@", "").replace("/", "-")}-${source.version}.tgz`);
  tarballPaths.push(file);

  const entries = tarEntries(file);
  if (!entries.some((entry) => entry.startsWith("package/dist/"))) {
    failures.push(`${source.name}: tarball has no dist/`);
  }
  for (const forbidden of ["package/src/", "package/tests/"]) {
    if (entries.some((entry) => entry.startsWith(forbidden))) {
      failures.push(`${source.name}: tarball contains ${forbidden}`);
    }
  }

  const manifest = JSON.parse(tarFile(file, "package/package.json"));
  if (manifest.private === true) failures.push(`${source.name}: tarball is private`);
  if (manifest.license !== "Apache-2.0" || !entries.includes("package/LICENSE")) {
    failures.push(`${source.name}: tarball is not licensed Apache-2.0 with a LICENSE file`);
  }
  if (JSON.stringify(manifest).includes("workspace:")) {
    failures.push(`${source.name}: tarball still has a workspace: dependency`);
  }
  for (const [key, target] of Object.entries(manifest.exports)) {
    const entry = `package/${target.default.replace(/^\.\//, "")}`;
    if (!entries.includes(entry)) failures.push(`${source.name}: export ${key} points at missing ${entry}`);
    if (target.default.includes("/src/")) failures.push(`${source.name}: export ${key} points at src`);
    if (key !== "./package.json") specifiers.push(`${source.name}${key.slice(1)}`);
  }
}

const consumer = join(work, "consumer");
mkdirSync(consumer);
writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
execFileSync("npm", ["install", "--no-audit", "--no-fund", ...tarballPaths, "react@^19.0.0", "react-dom@^19.0.0"], {
  cwd: consumer,
  stdio: "inherit",
});
writeFileSync(
  join(consumer, "import-all.mjs"),
  `const specifiers = ${JSON.stringify(specifiers)};
const failed = [];
for (const specifier of specifiers) {
  try {
    await import(specifier);
  } catch (error) {
    failed.push(specifier + ": " + error.message);
  }
}
if (failed.length > 0) {
  console.error(failed.join("\\n"));
  process.exitCode = 1;
}
console.log(specifiers.length - failed.length + " of " + specifiers.length + " entry points import");
`,
);
try {
  execFileSync(process.execPath, ["import-all.mjs"], { cwd: consumer, stdio: "inherit" });
} catch {
  failures.push("some public entry points failed to import from the packed tarballs");
}

const commonJSConsumer = join(consumer, "commonjs");
mkdirSync(commonJSConsumer);
writeFileSync(
  join(commonJSConsumer, "typesAll.ts"),
  specifiers.map((specifier, index) => `import type * as entry${index} from "${specifier}";\n`).join("") +
    `export type All = [${specifiers.map((_, index) => `typeof entry${index}`).join(", ")}];\n`,
);
writeFileSync(
  join(commonJSConsumer, "tsconfig.json"),
  JSON.stringify({
    compilerOptions: {
      module: "commonjs",
      moduleResolution: "node10",
      ignoreDeprecations: "5.0",
      strict: true,
      skipLibCheck: true,
      noEmit: true,
    },
    files: ["typesAll.ts"],
  }),
);
try {
  execFileSync(join(root, "node_modules", ".bin", "tsc"), ["-p", commonJSConsumer], { stdio: "inherit" });
} catch {
  failures.push("some public entry points have no types under CommonJS node10 resolution");
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`packed and imported ${packages.length} packages from ${work}`);
}
