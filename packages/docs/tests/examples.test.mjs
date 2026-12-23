import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { URL } from "node:url";

const repository = new URL("../../../", import.meta.url);
const contentDirectory = new URL("docs/organizations/", repository);
const exampleDirectories = ["packages/react/examples/", "packages/sdk/examples/", "packages/server/examples/"];
const shortenedBlocks = [
  ["agent-guide", "cb482be76ed6131c"],
  ["api", "d1daf5fb6058fd7e"],
  ["assistants", "276ae72b7e76b098"],
  ["client-tools", "2c48142dd186e929"],
  ["dictation", "8dcf58494f066eb9"],
  ["key-recovery", "acb1219e9249dcea"],
  ["quick-start", "a79b7c0f163db348"],
  ["quick-start", "2c48142dd186e929"],
  ["quick-start", "10460dcec3f608d5"],
  ["session-tokens", "0370fd71bed67adf"],
];
const fence = /^( *)(`{3,}|~{3,})(ts|tsx|typescript)\b[^\n]*\n([\s\S]*?)^\1\2$/gim;

function examples() {
  return exampleDirectories.flatMap((directory) => {
    const folder = new URL(directory, repository);
    return readdirSync(folder)
      .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
      .map((name) => ({ path: `${directory}${name}`, text: readFileSync(new URL(name, folder), "utf8") }));
  });
}

function codeBlocks(page) {
  const text = readFileSync(new URL(`${page}.md`, contentDirectory), "utf8");
  return [...text.matchAll(fence)].map((match) => match[4].replace(new RegExp(`^ {0,${match[1].length}}`, "gm"), ""));
}

function pages() {
  return readdirSync(contentDirectory)
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -3));
}

function fingerprint(block) {
  return createHash("sha256").update(block).digest("hex").slice(0, 16);
}

function isExcerpt(text, block) {
  return text.startsWith(block) || text.includes(`\n${block}`);
}

function isShortened(page, block) {
  return shortenedBlocks.some(([name, hash]) => name === page && fingerprint(block) === hash);
}

test("every TypeScript block of the guides is an excerpt of an example file, except the shortened blocks listed here by the SHA-256 of their whole text", () => {
  const files = examples();
  const drifted = [];
  for (const page of pages()) {
    for (const block of codeBlocks(page)) {
      if (!isShortened(page, block) && !files.some((file) => isExcerpt(file.text, block))) {
        drifted.push(`${page}.md: ${block.split("\n")[0]}`);
      }
    }
  }
  assert.deepEqual(drifted, []);
});

test("every shortened block listed here still exists unchanged and is not an excerpt, so the list holds no stale entry", () => {
  const files = examples();
  const stale = shortenedBlocks.filter(([page, hash]) => {
    const block = codeBlocks(page).find((candidate) => fingerprint(candidate) === hash);
    return block === undefined || files.some((file) => isExcerpt(file.text, block));
  });
  assert.deepEqual(stale, []);
});

test("the first two TypeScript code blocks of the agent guide equal the quick start examples", () => {
  const [backend, panel] = codeBlocks("agent-guide");
  assert.equal(backend, readFileSync(new URL("packages/server/examples/quickStartBackend.ts", repository), "utf8"));
  assert.equal(panel, readFileSync(new URL("packages/react/examples/quickStartPanel.tsx", repository), "utf8"));
});
