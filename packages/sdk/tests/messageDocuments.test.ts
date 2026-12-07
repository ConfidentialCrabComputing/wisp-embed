import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import { describe, expect, it, vi } from "vitest";
import {
  checkedDocument,
  InvalidDocument,
  sendWithDocuments,
  uploadDocument,
} from "../src/messageDocuments.js";
import type {
  DocumentTarget,
  PreparedDocument,
} from "../src/messageDocuments.js";
import type { Transport } from "../src/transport.js";
import type { TurnOutcome } from "../src/turnStream.js";

const capabilities: Capabilities = {
  maxMessageBytes: 16_384,
  images: {
    readable: true,
    mediaTypes: ["image/png"],
    maxImageBytes: 1024,
    maxImagesPerMessage: 1,
  },
  documents: {
    mediaTypes: ["application/pdf", "text/plain"],
    maxDocumentBytes: 1024,
    maxDocumentsPerMessage: 2,
  },
  dictation: false,
};

const conversationID = "00000000-0000-4000-8000-000000000001";

function uploads(): {
  target: DocumentTarget;
  sent: { path: string; name: string | undefined }[];
} {
  const sent: { path: string; name: string | undefined }[] = [];
  const transport = {
    send: vi.fn(
      async (path: string, init: { headers?: Record<string, string> }) => {
        sent.push({ path, name: init.headers?.["x-document-name"] });
        const documentID = path.split("/").at(-1) ?? "";
        return new Response(
          JSON.stringify({
            documentID,
            name: "notes.txt",
            mediaType: "text/plain",
            byteLength: 5,
            characters: 5,
            readable: true,
          }),
          { status: 201 },
        );
      },
    ),
  } as unknown as Transport;
  return { target: { transport, assistantID: "a", conversationID }, sent };
}

function prepared(documentID: string): PreparedDocument {
  return {
    conversationID,
    file: new Blob(["notes"]),
    documentID,
    description: {
      documentID,
      name: "notes.txt",
      mediaType: "text/plain",
      byteLength: 5,
      characters: 5,
      readable: true,
    },
    sent: false,
  };
}

describe("documents in the SDK", () => {
  it("checks a document's size, name and kind before anything is sent", async () => {
    await expect(
      checkedDocument(new Blob(["%PDF-1.4"]), "  report.pdf ", capabilities),
    ).resolves.toBe("report.pdf");
    await expect(
      checkedDocument(
        new Blob([new Uint8Array(2048)]),
        "big.txt",
        capabilities,
      ),
    ).rejects.toEqual(new InvalidDocument("documentTooLarge"));
    await expect(
      checkedDocument(new Blob(["x"]), "\u0000", capabilities),
    ).rejects.toEqual(new InvalidDocument("documentNameNotAllowed"));
    await expect(
      checkedDocument(new Blob(["x"]), "old.xls", capabilities),
    ).rejects.toEqual(new InvalidDocument("legacyOffice"));
    await expect(
      checkedDocument(
        new Blob([new Uint8Array([1, 0, 2])]),
        "blob.bin",
        capabilities,
      ),
    ).rejects.toEqual(new InvalidDocument("unsupportedDocument"));
    await expect(
      checkedDocument(new Blob(["x"]), "a.txt", {
        ...capabilities,
        documents: undefined,
      }),
    ).rejects.toEqual(new InvalidDocument("documentsNotAccepted"));
  });

  it("uploads every document again under a new ID and sends once more when the service no longer holds one, then marks them sent", async () => {
    const { target, sent } = uploads();
    const notes = prepared("00000000-0000-4000-8000-0000000000aa");
    const outcomes: TurnOutcome[] = [
      {
        status: "failed",
        reason: "refused",
        httpStatus: 404,
        code: "documentNotFound",
      },
      { status: "completed", text: "ok" },
    ];
    const send = vi.fn(async (_documentIDs: string[], accepted: () => void) => {
      const outcome = outcomes.shift() ?? { status: "completed" as const, text: "" };
      if (outcome.status === "completed") {
        accepted();
      }
      return outcome;
    });
    expect(await sendWithDocuments(target, [notes], send)).toEqual({
      status: "completed",
      text: "ok",
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toEqual(["00000000-0000-4000-8000-0000000000aa"]);
    expect(notes.documentID).not.toBe("00000000-0000-4000-8000-0000000000aa");
    expect(send.mock.calls[1]?.[0]).toEqual([notes.documentID]);
    expect(sent).toEqual([
      {
        path: `/v1/assistants/a/conversations/${conversationID}/documents/${notes.documentID}`,
        name: "notes.txt",
      },
    ]);
    expect(notes.sent).toBe(true);
  });

  it("keeps a document unsent when the message is refused before the service takes it, and refuses a document of another Conversation", async () => {
    const { target } = uploads();
    const notes = prepared("00000000-0000-4000-8000-0000000000bb");
    expect(
      await sendWithDocuments(target, [notes], async () => ({
        status: "failed",
        reason: "refused",
        httpStatus: 400,
        code: "invalidRequest",
      })),
    ).toMatchObject({ status: "failed" });
    expect(notes.sent).toBe(false);
    const elsewhere = {
      ...prepared("00000000-0000-4000-8000-0000000000cc"),
      conversationID: "00000000-0000-4000-8000-000000000002",
    };
    await expect(
      sendWithDocuments(target, [elsewhere], async () => ({
        status: "completed",
        text: "",
      })),
    ).rejects.toEqual(new InvalidDocument("documentOfAnotherConversation"));
  });

  it("waits and sends an upload again while the service's readers are busy, and gives up on another refusal", async () => {
    vi.useFakeTimers();
    try {
      const answers = [
        new Response(JSON.stringify({ error: "documentReaderBusy" }), { status: 429 }),
        new Response(JSON.stringify({ error: "documentReaderBusy" }), { status: 503 }),
        new Response(JSON.stringify({ documentID: "00000000-0000-4000-8000-0000000000dd", name: "a.txt", mediaType: "text/plain", byteLength: 1, characters: 1, readable: true }), { status: 201 }),
      ];
      const send = vi.fn(async () => answers.shift() ?? new Response(null, { status: 500 }));
      const target = { transport: { send } as unknown as Transport, assistantID: "a", conversationID };
      const uploaded = uploadDocument(target, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000dd");
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(uploaded).resolves.toMatchObject({ name: "a.txt" });
      expect(send).toHaveBeenCalledTimes(3);
      const refused = vi.fn(async () => new Response(JSON.stringify({ error: "tooManyUnsentDocuments" }), { status: 409 }));
      await expect(uploadDocument({ ...target, transport: { send: refused } as unknown as Transport }, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000ee")).rejects.toMatchObject({ code: "tooManyUnsentDocuments" });
      expect(refused).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
