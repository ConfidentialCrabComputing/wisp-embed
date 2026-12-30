import { createMemoryKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DocumentReader } from "../../src/documentChild.js";
import { expiredUnsentDocuments } from "../../src/documentStore.js";
import { createTestAssistant, publicDocument } from "../helpers/api.js";
import { pdfOf } from "../helpers/documentFixtures.js";
import { invoicePNG } from "../helpers/images.js";
import { databaseURL, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
let clients: AssistantClient[] = [];
const held: (() => void)[] = [];
const database = new pg.Pool({ connectionString: databaseURL });
const caps = { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 50_000_000, tokensPerMonth: 500_000_000, concurrentTurns: 20 };
const image = () => new Blob([Uint8Array.from(invoicePNG)], { type: "image/png" });

beforeEach(async () => {
  const readDocument: DocumentReader = (_name, _bytes, mediaType) =>
    new Promise((resolve) => {
      held.push(() => resolve({ kind: "unreadable", mediaType }));
    });
  stack = await startStack({}, undefined, { readDocument });
  stack.fake.set({ deltas: ["Seen"] });
});

afterEach(async () => {
  for (const release of held) {
    release();
  }
  held.length = 0;
  for (const client of clients) {
    client.close();
  }
  clients = [];
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

async function publicAssistant(limits: Record<string, number>): Promise<string> {
  const document = publicDocument({ name: "attachments", limits: { ...caps, imagesPerMessage: 2, documentsPerMessage: 2, ...limits } });
  return (await createTestAssistant(stack.service.url, stack.key, document)).assistantID;
}

function browserKeyClient(assistantID: string): AssistantClient {
  const client = createAssistantClient({ serviceURL: stack.service.url, assistantID, verification: "off", browserKeyStore: createMemoryKeyStore() });
  clients.push(client);
  return client;
}

async function chargedBytes(assistantID: string): Promise<number> {
  const { rows } = await database.query<{ bytes: string }>("SELECT coalesce(sum(bytes), 0)::text AS bytes FROM attachment_usage WHERE assistant_id = $1", [assistantID]);
  return Number(rows[0]?.bytes);
}

async function documentStates(conversationID: string): Promise<string[]> {
  const { rows } = await database.query<{ state: string }>(
    "SELECT d.state FROM conversation_documents d JOIN conversations c ON d.conversation_key = c.conversation_key WHERE c.conversation_id = $1 ORDER BY d.created_at",
    [conversationID],
  );
  return rows.map((row) => row.state);
}

async function nextUTCMidnight(): Promise<string> {
  const { rows } = await database.query<{ midnight: Date }>("SELECT ((now() AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE 'UTC' AS midnight");
  return (rows[0]?.midnight ?? new Date()).toISOString();
}

describe("the attachments of a public Assistant", () => {
  it("lists their limits, take a document and an image under the daily budget, and charge only the Assistant that sets one", async () => {
    const assistantID = await publicAssistant({ attachmentBytesPerDay: 10_000_000, concurrentDocumentReads: 2 });
    const client = browserKeyClient(assistantID);
    const capabilities = await client.capabilities();
    expect([capabilities.maxAttachmentBytesPerDay, capabilities.documents?.maxConcurrentReads, capabilities.images.maxImagesPerMessage, capabilities.documents?.maxDocumentsPerMessage]).toEqual([10_000_000, 2, 2, 2]);
    const conversation = client.startConversation();
    const notes = await conversation.prepareDocument(new Blob(["Ship on Friday"]), "notes.txt");
    expect(await conversation.sendMessage("Read both", { images: [image()], documents: [notes] })).toMatchObject({ status: "completed", text: "Seen" });
    expect((await conversation.read()).entries[0]).toMatchObject({ kind: "endUserMessage", images: [{ mediaType: "image/png" }], documents: [{ name: "notes.txt", readable: true }] });
    expect(await chargedBytes(assistantID)).toBe("Ship on Friday".length + invoicePNG.length);
    expect((await stack.client.capabilities()).maxAttachmentBytesPerDay).toBeUndefined();
    const withBackend = await stack.conversation.prepareDocument(new Blob(["Backend notes"]), "notes.txt");
    expect(await stack.conversation.sendMessage("Read both", { images: [image()], documents: [withBackend] })).toMatchObject({ status: "completed" });
    expect(await chargedBytes(stack.assistant.assistantID)).toBe(0);
  });

  it("refuse a document and an image past the daily budget with the next UTC day, store neither, and leave text working", async () => {
    const assistantID = await publicAssistant({ attachmentBytesPerDay: invoicePNG.length + 10, concurrentDocumentReads: 2 });
    const client = browserKeyClient(assistantID);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Look", { images: [image()] })).toMatchObject({ status: "completed" });
    await expect(conversation.prepareDocument(new Blob(["Eleven byte"]), "notes.txt")).rejects.toMatchObject({ reason: "refused", httpStatus: 429, code: "attachmentBudgetExhausted", retryAt: await nextUTCMidnight() });
    const other = browserKeyClient(assistantID).startConversation();
    expect(await other.sendMessage("Look again", { images: [image()] })).toMatchObject({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 429, code: "attachmentBudgetExhausted", retryAt: await nextUTCMidnight() });
    expect(await documentStates(conversation.conversationID)).toEqual([]);
    expect(await chargedBytes(assistantID)).toBe(invoicePNG.length);
    expect(await other.sendMessage("Just text")).toMatchObject({ status: "completed", text: "Seen" });
    expect((await other.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    expect(client.getStatus().state).toBe("ok");
  });

  it("refuse a document or images larger than the whole daily budget for good, with no retry time", async () => {
    const budget = invoicePNG.length + 10;
    const assistantID = await publicAssistant({ attachmentBytesPerDay: budget, concurrentDocumentReads: 2 });
    const conversation = browserKeyClient(assistantID).startConversation();
    await expect(conversation.prepareDocument(new Blob(["x".repeat(budget + 1)]), "notes.txt")).rejects.toMatchObject({ reason: "documentTooLarge" });
    expect(await conversation.sendMessage("Look", { images: [image(), image()] })).toMatchObject({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 409, code: "attachmentExceedsAssistantBudget" });
    expect(await chargedBytes(assistantID)).toBe(0);
    expect(await conversation.sendMessage("Just text")).toMatchObject({ status: "completed" });
  });

  it("cap PDF reads across Browser Keys, and charge a read the queue refused once, when it runs", async () => {
    const assistantID = await publicAssistant({ attachmentBytesPerDay: 10_000_000, concurrentDocumentReads: 1 });
    const first = browserKeyClient(assistantID).startConversation();
    const second = browserKeyClient(assistantID).startConversation();
    const firstPDF = pdfOf(["First"]);
    const secondPDF = pdfOf(["Second report"]);
    const reading = first.prepareDocument(new Blob([Uint8Array.from(firstPDF)]), "first.pdf");
    await waitFor(() => held.length === 1, 5_000);
    const puts = () => stack.innerRequests.filter((request) => request.method === "PUT" && request.path.includes(second.conversationID)).length;
    const waiting = second.prepareDocument(new Blob([Uint8Array.from(secondPDF)]), "second.pdf");
    await waitFor(() => puts() === 1, 5_000);
    const refusedAt = Date.now();
    await waitFor(() => puts() >= 2, 10_000);
    expect(Date.now() - refusedAt).toBeGreaterThanOrEqual(4_000);
    expect(held).toHaveLength(1);
    expect(await chargedBytes(assistantID)).toBe(firstPDF.length);
    held[0]?.();
    await reading;
    await waitFor(() => held.length === 2, 10_000);
    held[1]?.();
    expect((await waiting).description).toMatchObject({ name: "second.pdf", readable: false });
    expect(await chargedBytes(assistantID)).toBe(firstPDF.length + secondPDF.length);
  }, 60_000);

  it("keep sent documents with the Conversation after a cancelled Turn, and charge an expired one again when the SDK uploads it once more", async () => {
    const assistantID = await publicAssistant({ attachmentBytesPerDay: 10_000_000, concurrentDocumentReads: 1 });
    const client = browserKeyClient(assistantID);
    const cancelled = client.startConversation();
    stack.fake.set({ scenario: "stall", deltas: ["Partial "] });
    const memo = await cancelled.prepareDocument(new Blob(["Memo"]), "memo.txt");
    const sent = cancelled.sendMessage("Read the memo", { documents: [memo] });
    await waitFor(async () => (await documentStates(cancelled.conversationID)).includes("sent"), 10_000);
    expect(await cancelled.stop()).toBe("cancelled");
    expect(await sent).toMatchObject({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    stack.fake.set({ scenario: "reply", deltas: ["Seen"] });
    expect(await documentStates(cancelled.conversationID)).toEqual(["sent"]);
    await cancelled.delete();
    expect(await documentStates(cancelled.conversationID)).toEqual([]);
    const conversation = client.startConversation();
    const notes = await conversation.prepareDocument(new Blob(["Old notes"]), "notes.txt");
    await database.query("UPDATE conversation_documents SET created_at = now() - interval '1 hour' WHERE document_id = $1", [notes.documentID]);
    await database.query(expiredUnsentDocuments);
    expect(await conversation.sendMessage("Read it", { documents: [notes] })).toMatchObject({ status: "completed" });
    expect(await chargedBytes(assistantID)).toBe("Memo".length + 2 * "Old notes".length);
  }, 60_000);
});
