import pg from "pg";
import { afterAll, afterEach, expect, it } from "vitest";
import type { DocumentReader } from "../../src/documentChild.js";
import type { DocumentReadLogRecord } from "../../src/log.js";
import { pdfOf } from "../helpers/documentFixtures.js";
import { databaseURL, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack | undefined;
const held: (() => void)[] = [];
const database = new pg.Pool({ connectionString: databaseURL });

afterEach(async () => {
  for (const release of held) {
    release();
  }
  held.length = 0;
  await stack?.close();
});

afterAll(async () => {
  await database.end();
});

async function processingCount(conversationID: string): Promise<number> {
  const { rows } = await database.query<{ count: string }>(
    "SELECT count(*) FROM conversation_documents d JOIN conversations c ON d.conversation_key = c.conversation_key WHERE c.conversation_id = $1 AND d.state = 'processing'",
    [conversationID],
  );
  return Number(rows[0]?.count);
}

function file(bytes: Uint8Array): Blob {
  return new Blob([Uint8Array.from(bytes)]);
}

it("reads a text file in the service while the End User's PDF holds a child reader, and logs each read's wait without its name", async () => {
  const readDocument: DocumentReader = (_name, _bytes, mediaType) =>
    new Promise((resolve) => {
      held.push(() => resolve({ kind: "unreadable", mediaType }));
    });
  stack = await startStack({}, undefined, { readDocument });
  const { conversation, logs } = stack;
  const first = conversation.prepareDocument(file(pdfOf(["First"])), "first-secret.pdf");
  await waitFor(() => held.length === 1, 500);
  const notes = await conversation.prepareDocument(file(new TextEncoder().encode("Ship on Friday")), "notes-secret.txt");
  expect(notes.description).toMatchObject({ name: "notes-secret.txt", mediaType: "text/plain", readable: true });
  const second = conversation.prepareDocument(file(pdfOf(["Second"])), "second-secret.pdf");
  await waitFor(async () => (await processingCount(conversation.conversationID)) === 2, 500);
  expect(held).toHaveLength(1);
  held[0]?.();
  await waitFor(() => held.length === 2, 500);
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
