import { afterEach, expect, it } from "vitest";
import type { DocumentReader } from "../../src/documentChild.js";
import type { DocumentReadLogRecord } from "../../src/log.js";
import { pdfOf } from "../helpers/documentFixtures.js";
import { startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack | undefined;

afterEach(async () => {
  await stack?.close();
});

function file(bytes: Uint8Array): Blob {
  return new Blob([Uint8Array.from(bytes)]);
}

it("reads a text file in the service while the End User's PDF holds a child reader, and logs each read's wait without its name", async () => {
  const held: (() => void)[] = [];
  const readDocument: DocumentReader = (_name, _bytes, mediaType) =>
    new Promise((resolve) => {
      held.push(() => resolve({ kind: "unreadable", mediaType }));
    });
  stack = await startStack({}, undefined, { readDocument });
  const { conversation, logs } = stack;
  const first = conversation.prepareDocument(file(pdfOf(["First"])), "first-secret.pdf");
  await waitFor(() => held.length === 1);
  const notes = await conversation.prepareDocument(file(new TextEncoder().encode("Ship on Friday")), "notes-secret.txt");
  expect(notes.description).toMatchObject({ name: "notes-secret.txt", mediaType: "text/plain", readable: true });
  const second = conversation.prepareDocument(file(pdfOf(["Second"])), "second-secret.pdf");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(held).toHaveLength(1);
  held[0]?.();
  await waitFor(() => held.length === 2);
  held[1]?.();
  await Promise.all([first, second]);
  const reads = logs.filter((record): record is DocumentReadLogRecord => record.route === "documentRead");
  expect(reads).toEqual([
    { route: "documentRead", reader: "service", waitMs: 0, durationMs: expect.any(Number) },
    { route: "documentRead", reader: "child", waitMs: expect.any(Number), durationMs: expect.any(Number) },
    { route: "documentRead", reader: "child", waitMs: expect.any(Number), durationMs: expect.any(Number) },
  ]);
  expect(reads[2]?.waitMs).toBeGreaterThan(0);
  expect(JSON.stringify(logs)).not.toContain("secret");
}, 60_000);
