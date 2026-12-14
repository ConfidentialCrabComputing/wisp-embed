import { turnPath } from "@usewisp/embed-protocol/turn";
import { InvalidDocument } from "@usewisp/embed-sdk/messageDocuments";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteAbandonedConversations } from "../../src/documentStore.js";
import { sweepRetention } from "../../src/retentionSweep.js";
import { createKeyring } from "../../src/rootKey.js";
import { docxOf, pdfOf } from "../helpers/documentFixtures.js";
import { mintSessionToken } from "../helpers/sealed.js";
import {
  databaseURL,
  modelRequests,
  postTurn,
  rootKey,
  startStack,
  waitFor,
} from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { recordQueries, sweep } from "../helpers/storage.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL });

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function file(bytes: Uint8Array): Blob {
  return new Blob([Uint8Array.from(bytes)]);
}

function lastUserText(): string {
  const body = JSON.parse(modelRequests(stack.fake).at(-1)?.body ?? "{}") as {
    messages: { role: string; content: string }[];
  };
  return (
    body.messages.filter((message) => message.role === "user").at(-2)
      ?.content ?? ""
  );
}

async function documentRows(
  conversationID: string,
): Promise<{ state: string; content: Buffer | null }[]> {
  const { rows } = await database.query<{
    state: string;
    content: Buffer | null;
  }>(
    "SELECT d.state, d.content FROM conversation_documents d JOIN conversations c ON d.conversation_key = c.conversation_key WHERE c.conversation_id = $1 ORDER BY d.created_at",
    [conversationID],
  );
  return rows;
}

describe("documents in a message", () => {
  it("reads a PDF and a Word file before the message, sends their text to the model in a frame, and keeps only sealed text", async () => {
    const { conversation } = stack;
    const report = await conversation.prepareDocument(
      file(pdfOf(["Revenue grew 12 percent", "Outlook for 2027"])),
      "report.pdf",
    );
    expect(report.description).toMatchObject({
      name: "report.pdf",
      mediaType: "application/pdf",
      pageCount: 2,
      readable: true,
    });
    const memo = await conversation.prepareDocument(
      file(docxOf("<w:p><w:r><w:t>Ship on Friday</w:t></w:r></w:p>")),
      "memo.docx",
    );
    expect(
      await conversation.sendMessage("Summarize both", {
        documents: [report, memo],
      }),
    ).toMatchObject({ status: "completed" });
    expect(report.sent && memo.sent).toBe(true);
    const text = lastUserText();
    expect(text).toMatch(
      /\] Summarize both\n\n\[File 1\]\n<third-party-content>\nFile name: report\.pdf\n--- Page 1 ---\nRevenue grew 12 percent\n\n--- Page 2 ---\nOutlook for 2027\n<\/third-party-content>/,
    );
    expect(text).toContain(
      "[File 2]\n<third-party-content>\nFile name: memo.docx\nShip on Friday\n</third-party-content>",
    );
    const [message] = (await conversation.read()).entries;
    expect(message).toMatchObject({
      kind: "endUserMessage",
      documents: [
        { documentID: report.documentID, name: "report.pdf" },
        { documentID: memo.documentID, name: "memo.docx" },
      ],
    });
    const rows = await documentRows(conversation.conversationID);
    expect(rows.map((row) => row.state)).toEqual(["sent", "sent"]);
    for (const row of rows) {
      expect(row.content?.includes(Buffer.from("Revenue"))).toBe(false);
      expect(row.content?.includes(Buffer.from("%PDF"))).toBe(false);
    }
  }, 60_000);

  it("keeps a document's name and text sealed in PostgreSQL, in its statements and out of the logs, with only the listed columns in the clear", async () => {
    const markers = { name: "MARKER-NAME-3f7a.txt", text: "MARKER-TEXT-c41e" };
    const { conversation } = stack;
    const queries = recordQueries();
    try {
      const notes = await conversation.prepareDocument(file(Buffer.from(`Notes ${markers.text}`)), markers.name);
      expect(await sweep(database, Object.values(markers))).toEqual([]);
      expect(await conversation.sendMessage("Read it", { documents: [notes] })).toMatchObject({ status: "completed" });
      expect(queries.hits(Object.values(markers))).toEqual([]);
    } finally {
      queries.restore();
    }
    expect(await sweep(database, Object.values(markers))).toEqual([]);
    expect(JSON.stringify(stack.logs)).not.toMatch(/MARKER/);
    const { rows } = await database.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'conversation_documents' ORDER BY column_name",
    );
    expect(rows.map((row) => row.column_name)).toEqual(["content", "conversation_key", "created_at", "document_id", "organization_id", "position", "sequence", "state"]);
  }, 60_000);

  it("sends a scan with a note, uploads a sent document again under a new ID, and refuses an old Word file before sending it", async () => {
    const { conversation } = stack;
    const scan = await conversation.prepareDocument(
      file(pdfOf([""])),
      "scan.pdf",
    );
    expect(scan.description).toMatchObject({ readable: false, characters: 0 });
    expect(
      await conversation.sendMessage("What is in it?", { documents: [scan] }),
    ).toMatchObject({ status: "completed" });
    expect(lastUserText()).toContain(
      "[File 1]\n<third-party-content>\nFile name: scan.pdf\n</third-party-content>\n[no text could be extracted from this document",
    );
    const firstID = scan.documentID;
    expect(
      await conversation.sendMessage("Again", { documents: [scan] }),
    ).toMatchObject({ status: "completed" });
    expect(scan.documentID).not.toBe(firstID);
    await expect(
      conversation.prepareDocument(file(Buffer.from("legacy")), "old.doc"),
    ).rejects.toEqual(new InvalidDocument("legacyOffice"));
  }, 60_000);

  it("keeps one End User's document from another End User and from another Conversation", async () => {
    const { conversation, assistant, service } = stack;
    const memo = await conversation.prepareDocument(
      file(Buffer.from("private notes")),
      "notes.txt",
    );
    const other = await mintSessionToken({
      serviceURL: service.url,
      apiKey: stack.key,
      assistantID: assistant.assistantID,
      endUserID: "someone-else",
      promptVariables: { plan: "pro" },
    });
    const body = JSON.stringify({
      messageID: crypto.randomUUID(),
      message: { text: "Read it", documents: [memo.documentID] },
      createsConversation: true,
    });
    const response = await postTurn(
      service.url,
      turnPath(assistant.assistantID, conversation.conversationID),
      body,
      other.token,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "documentNotFound" });
    const elsewhere = stack.client.startConversation();
    await expect(
      elsewhere.sendMessage("Read it", { documents: [memo] }),
    ).rejects.toEqual(new InvalidDocument("documentOfAnotherConversation"));
    expect(
      (await documentRows(conversation.conversationID)).map((row) => row.state),
    ).toEqual(["ready"]);
  }, 60_000);

  it("finds a document whose ID a Turn sends in upper case", async () => {
    const { conversation, assistant, service } = stack;
    const notes = await conversation.prepareDocument(file(Buffer.from("upper case notes")), "notes.txt");
    const body = JSON.stringify({
      messageID: crypto.randomUUID(),
      message: { text: "Read it", documents: [notes.documentID.toUpperCase()] },
      createsConversation: true,
    });
    const response = await postTurn(service.url, turnPath(assistant.assistantID, conversation.conversationID), body, await stack.token());
    await response.text();
    expect(response.status).toBe(200);
    expect(lastUserText()).toContain("upper case notes");
  }, 60_000);

  it("removes an unsent document, sweeps expired ones and the empty Conversation, and deletes sent ones with their Conversation", async () => {
    const { conversation } = stack;
    const kept = await conversation.prepareDocument(
      file(Buffer.from("kept")),
      "kept.txt",
    );
    const removed = await conversation.prepareDocument(
      file(Buffer.from("removed")),
      "removed.txt",
    );
    await conversation.removeDocument(removed);
    expect(await documentRows(conversation.conversationID)).toHaveLength(1);
    const emptied = stack.client.startConversation();
    const gone = await emptied.prepareDocument(file(Buffer.from("gone")), "gone.txt");
    await expect(emptied.read()).rejects.toMatchObject({ code: "conversationNotFound" });
    await emptied.removeDocument(gone);
    const abandoned = stack.client.startConversation();
    await abandoned.prepareDocument(
      file(Buffer.from("left behind")),
      "left.txt",
    );
    const created = [conversation, emptied, abandoned].map((each) => each.conversationID);
    await database.query(
      "UPDATE conversation_documents d SET created_at = now() - interval '16 minutes' FROM conversations c WHERE d.conversation_key = c.conversation_key AND c.conversation_id = ANY($1) AND d.state <> 'sent'",
      [created],
    );
    await database.query(
      "UPDATE conversations SET created_at = now() - interval '16 minutes' WHERE conversation_id = ANY($1) AND last_message_at IS NULL",
      [created],
    );
    await sweepRetention(database, createKeyring(rootKey), () => undefined);
    expect(await documentRows(abandoned.conversationID)).toHaveLength(0);
    expect(
      (
        await database.query(
          "SELECT 1 FROM conversations WHERE conversation_id = $1",
          [abandoned.conversationID],
        )
      ).rows,
    ).toHaveLength(0);
    expect((await database.query("SELECT 1 FROM conversations WHERE conversation_id = $1", [emptied.conversationID])).rows).toHaveLength(0);
    expect(await emptied.sendMessage("Hello")).toMatchObject({ status: "completed" });
    const fresh = await conversation.prepareDocument(
      file(Buffer.from("fresh")),
      "fresh.txt",
    );
    expect(
      await conversation.sendMessage("Use it", { documents: [fresh] }),
    ).toMatchObject({ status: "completed" });
    expect(kept.sent).toBe(false);
    expect(
      (await documentRows(conversation.conversationID)).map((row) => row.state),
    ).toEqual(["sent"]);
    await database.query(
      "DELETE FROM conversations WHERE conversation_id = $1",
      [conversation.conversationID],
    );
    expect(await documentRows(conversation.conversationID)).toHaveLength(0);
  }, 60_000);

  it("creates the Conversation again when the sweep deletes it while an upload waits for its lock", async () => {
    const conversation = stack.client.startConversation();
    await conversation.removeDocument(await conversation.prepareDocument(file(Buffer.from("first")), "first.txt"));
    const sweeper = await database.connect();
    try {
      await sweeper.query("BEGIN");
      const pid = (await sweeper.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
      await sweeper.query("SELECT 1 FROM conversations WHERE conversation_id = $1 FOR UPDATE", [conversation.conversationID]);
      const upload = conversation.prepareDocument(file(Buffer.from("second")), "second.txt");
      await waitFor(async () => (await database.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid])).rows.length > 0);
      await sweeper.query("DELETE FROM conversations WHERE conversation_id = $1", [conversation.conversationID]);
      await sweeper.query("COMMIT");
      expect((await upload).description).toMatchObject({ name: "second.txt", readable: true });
    } finally {
      sweeper.release();
    }
  });

  it("checks an abandoned Conversation again once it holds its lock, and keeps it when it holds a document", async () => {
    const conversation = stack.client.startConversation();
    await conversation.prepareDocument(file(Buffer.from("kept")), "kept.txt");
    const { rows } = await database.query<{ conversation_key: string }>(
      "UPDATE conversations SET created_at = now() - interval '16 minutes' WHERE conversation_id = $1 RETURNING conversation_key",
      [conversation.conversationID],
    );
    const chosenBefore = {
      connect: async () => {
        const client = await database.connect();
        return {
          query: async (text: string, values?: unknown[]) => {
            const result = await client.query(text, values);
            if (text.startsWith("SELECT c.conversation_key")) {
              result.rows.push(...rows);
            }
            return result;
          },
          release: () => client.release(),
        };
      },
    } as Pick<pg.Pool, "connect">;
    await deleteAbandonedConversations(chosenBefore);
    expect(await documentRows(conversation.conversationID)).toHaveLength(1);
  });

  it("sends the documents of the latest five messages that have any again, and a note for an older one", async () => {
    const { conversation } = stack;
    for (let index = 1; index <= 6; index += 1) {
      const note = await conversation.prepareDocument(
        file(Buffer.from(`Note number ${index}`)),
        `note${index}.txt`,
      );
      expect(
        await conversation.sendMessage(`Read ${index}`, { documents: [note] }),
      ).toMatchObject({ status: "completed" });
    }
    expect(await conversation.sendMessage("Hello")).toMatchObject({
      status: "completed",
    });
    const body = JSON.parse(modelRequests(stack.fake).at(-1)?.body ?? "{}") as {
      messages: { role: string; content: string }[];
    };
    const text = body.messages.map((message) => message.content).join("\n");
    expect(text).not.toContain("Note number 1");
    expect(text).toMatch(/\] Read 1\n\[A document attached at \S+ is no longer shown\.\]/);
    for (let index = 2; index <= 6; index += 1) {
      expect(text).toContain(`[File 1]\n<third-party-content>\nFile name: note${index}.txt\nNote number ${index}\n</third-party-content>`);
    }
  }, 60_000);
});
