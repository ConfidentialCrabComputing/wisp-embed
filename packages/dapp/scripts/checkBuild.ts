import { buildProblems, readBuild } from "./buildCheck.js";

const directory = process.argv[2] ?? "dist";
const files = await readBuild(directory);
const problems = buildProblems(files);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`${directory}: ${files.length} files, no API key and no Organization route`);
