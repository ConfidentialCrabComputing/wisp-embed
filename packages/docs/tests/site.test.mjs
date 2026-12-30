import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { URL } from "node:url";

const siteURL = "https://docs.embed.usewisp.io";
const contentDirectory = new URL("../../../docs/organizations/", import.meta.url);
const readingOrder = [
  "index",
  "agent-guide",
  "concepts",
  "quick-start",
  "organization",
  "console",
  "members",
  "api-keys",
  "key-recovery",
  "assistants",
  "session-tokens",
  "static-sites",
  "react",
  "transcript",
  "client-tools",
  "knowledge-base",
  "page-context",
  "images",
  "documents",
  "dictation",
  "conversations",
  "statuses-and-errors",
  "usage-and-limits",
  "javascript-sdk",
  "go-live",
  "integration-requirements",
  "security",
  "guarantee",
  "assistant-document",
  "api",
  "cli",
  "limits",
];

function built(path) {
  return readFileSync(new URL(`../build/${path}`, import.meta.url), "utf8");
}

function source(page) {
  return readFileSync(new URL(`${page}.md`, contentDirectory), "utf8");
}

function frontMatter(page, key) {
  const match = source(page).match(new RegExp(`^${key}: "(.*)"$`, "m"));
  assert.ok(match, `${page}.md has no ${key} in its front matter`);
  return match[1];
}

function titleOf(page) {
  return source(page).match(/^# (.+)$/m)?.[1];
}

function lastLineOf(page) {
  return source(page).trimEnd().split("\n").at(-1);
}

function sectionOf(page, heading) {
  const text = source(page);
  const start = text.indexOf(`## ${heading}`);
  assert.ok(start >= 0, `${page}.md has no "${heading}" section`);
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start, end);
}

test("the reading order names every page of docs/organizations exactly once", () => {
  const pages = readdirSync(contentDirectory)
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -3));
  assert.deepEqual([...readingOrder].sort(), pages.sort());
});

test("the site names its own URL and serves its assets from the root", () => {
  const home = built("index.html");
  assert.equal(home.match(/rel=canonical href=(\S+)/)?.[1], `${siteURL}/`);
  const assets = [...home.matchAll(/(?:href|src)=(\/[^\s>"]+\.(?:css|js))/g)].map((match) => match[1]);
  assert.ok(assets.length > 0, "the page loads no stylesheet or script");
  for (const url of assets) {
    assert.match(url, /^\/assets\//, `${url} carries a path prefix`);
  }
});

test("every page is served as HTML and as a full Markdown copy", () => {
  for (const page of readingOrder) {
    let html = `${page}/index.html`;
    if (page === "index") {
      html = "index.html";
    }
    assert.ok(existsSync(new URL(`../build/${html}`, import.meta.url)), `${html} is missing`);
    const markdown = built(`${page}.md`);
    assert.ok(markdown.startsWith(`# ${titleOf(page)}\n\n> ${frontMatter(page, "description")}\n`), `${page}.md does not open with its title and summary`);
    assert.ok(markdown.trimEnd().endsWith(lastLineOf(page)), `${page}.md is cut short`);
  }
});

test("llms.txt lists every page's Markdown copy with its summary, in reading order", () => {
  const index = built("llms.txt");
  const entries = [...index.matchAll(/^- \[(.+?)\]\((\S+?)\): (.+)$/gm)].map((match) => ({ title: match[1], url: match[2], summary: match[3] }));
  assert.deepEqual(
    entries.map((entry) => entry.url),
    readingOrder.map((page) => `${siteURL}/${page}.md`),
  );
  for (const [position, page] of readingOrder.entries()) {
    assert.equal(entries[position]?.title, titleOf(page));
    assert.equal(entries[position]?.summary, frontMatter(page, "description"));
  }
  assert.match(index, /should read agent-guide\.md first/);
});

test("llms-full.txt holds every page from its title to its last line", () => {
  const full = built("llms-full.txt");
  for (const page of readingOrder) {
    const start = full.indexOf(`## ${titleOf(page)}`);
    assert.ok(start >= 0, `${page} is missing from llms-full.txt`);
    assert.ok(full.indexOf(lastLineOf(page), start) > start, `${page} is cut short in llms-full.txt`);
  }
});

test("the agent guide's Markdown copy keeps every hard rule and every done-check", () => {
  const guide = built("agent-guide.md");
  const rules = sectionOf("agent-guide", "Hard rules").match(/^\d+\. .+$/gm);
  const checks = sectionOf("agent-guide", "Before you say you are done").match(/^- \[ \] .+$/gm);
  assert.equal(rules?.length, 12);
  assert.ok((checks?.length ?? 0) > 10);
  for (const line of [...(rules ?? []), ...(checks ?? [])]) {
    assert.ok(guide.includes(line), `the agent guide lost: ${line.slice(0, 60)}`);
  }
});
