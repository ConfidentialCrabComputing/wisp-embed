import { readFileSync, writeFileSync } from "node:fs";

const packages = ["protocol", "sdk", "react", "server"];
const checkOnly = process.argv.includes("--check");
const drifted = [];

function publishTarget(sourcePath) {
  const match = /^\.\/src\/(.+)\.tsx?$/.exec(sourcePath);
  if (match === null) {
    throw new Error(`export target is not a source file: ${sourcePath}`);
  }
  return { types: `./dist/${match[1]}.d.ts`, default: `./dist/${match[1]}.js` };
}

for (const name of packages) {
  const file = new URL(`../packages/${name}/package.json`, import.meta.url);
  const original = readFileSync(file, "utf8");
  const manifest = JSON.parse(original);
  const exportsMap = Object.fromEntries(
    Object.entries(manifest.exports).map(([key, target]) => [key, publishTarget(target)]),
  );
  const typesMap = Object.fromEntries(
    Object.entries(exportsMap).map(([key, target]) => [key.slice(2), [target.types.slice(2)]]),
  );
  manifest.publishConfig = { access: "public", exports: exportsMap, typesVersions: { "*": typesMap } };
  const next = JSON.stringify(manifest, null, 2) + "\n";
  if (next === original) continue;
  if (checkOnly) {
    drifted.push(name);
    continue;
  }
  writeFileSync(file, next);
}

if (drifted.length > 0) {
  console.error(`publishConfig.exports is out of date in: ${drifted.join(", ")}. Run pnpm publish:exports.`);
  process.exitCode = 1;
}
