import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { URL } from "node:url";

const repository = new URL("../../../", import.meta.url);
const contentDirectory = new URL("docs/organizations/", repository);
const exampleDirectories = ["packages/react/examples/", "packages/sdk/examples/", "packages/server/examples/"];
const shortenedBlocks = [
  ["agent-guide", "export async function readUsage(server: ServerClient): Promise<Usage> {"],
  ["api", 'import type { ServerClient, ServerRequest } from "@usewisp/embed-server/serverClient";'],
  ["assistants", "export function helpAssistant(name: string, origin: string) {"],
  ["client-tools", 'useConversationClientTool("createTask", async (args, { signal }) => {'],
  ["dictation", "const dictation = useDictation();"],
  ["key-recovery", 'import { enroll } from "@usewisp/embed-server/enrollment";'],
  ["quick-start", 'import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";'],
  ["quick-start", 'import { useState } from "react";'],
  ["quick-start", 'useConversationClientTool("createTask", async (args, { signal }) => {'],
  ["session-tokens", "server.mintSessionToken({ assistantID, endUserID: user.userID, usageGroupID: user.accountID, promptVariables: { firstName: user.firstName } });"],
];

function examples() {
  return exampleDirectories.flatMap((directory) => {
    const folder = new URL(directory, repository);
    return readdirSync(folder).map((name) => ({ path: `${directory}${name}`, text: readFileSync(new URL(name, folder), "utf8") }));
  });
}

function codeBlocks(page) {
  const text = readFileSync(new URL(`${page}.md`, contentDirectory), "utf8");
  return [...text.matchAll(/^```(ts|tsx)\n([\s\S]*?)^```$/gm)].map((match) => match[2]);
}

function pages() {
  return readdirSync(contentDirectory)
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -3));
}

function isShortened(page, block) {
  return shortenedBlocks.some(([name, firstLine]) => name === page && block.split("\n")[0] === firstLine);
}

test("every TypeScript block of the guides is an excerpt of an example file, except the shortened blocks listed here", () => {
  const files = examples();
  const drifted = [];
  for (const page of pages()) {
    for (const block of codeBlocks(page)) {
      if (!isShortened(page, block) && !files.some((file) => file.text.includes(block))) {
        drifted.push(`${page}.md: ${block.split("\n")[0]}`);
      }
    }
  }
  assert.deepEqual(drifted, []);
});

test("every shortened block listed here still exists, so the list shrinks when a guide changes", () => {
  const missing = shortenedBlocks.filter(([page, firstLine]) => !codeBlocks(page).some((block) => block.split("\n")[0] === firstLine));
  assert.deepEqual(missing, []);
});

test("the two code blocks of the agent guide equal the quick start examples", () => {
  const [backend, panel] = codeBlocks("agent-guide");
  assert.equal(backend, readFileSync(new URL("packages/server/examples/quickStartBackend.ts", repository), "utf8"));
  assert.equal(panel, readFileSync(new URL("packages/react/examples/quickStartPanel.tsx", repository), "utf8"));
});
