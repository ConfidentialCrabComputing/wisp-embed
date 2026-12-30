import type { Capabilities } from "@usewisp/embed-protocol/capabilities";
import { describe, expect, it, vi } from "vitest";
import {
  busyDelay,
  checkedDocument,
  heldDocuments,
  InvalidDocument,
  prepareDocument,
  sendWithDocuments,
  uploadDocument,
  uploadSlots,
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
  return { target: { transport, assistantID: "a", conversationID, uploads: uploadSlots() }, sent };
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

  it("refuses a document past maxDocumentsPerMessage before its upload, counting the uploads still running, until a prepared one is sent", async () => {
    const { target, sent } = uploads();
    const held = heldDocuments();
    const settled = await Promise.allSettled(
      ["a.txt", "b.txt", "c.txt"].map((name) => prepareDocument(target, held, capabilities, new Blob(["notes"]), name)),
    );
    expect(settled.filter((result) => result.status === "rejected").map((result) => result.reason)).toEqual([new InvalidDocument("tooManyDocuments")]);
    expect(sent).toHaveLength(2);
    await expect(prepareDocument(target, held, capabilities, new Blob(["notes"]), "d.txt")).rejects.toEqual(new InvalidDocument("tooManyDocuments"));
    for (const document of held.prepared) {
      document.sent = true;
    }
    await expect(prepareDocument(target, held, capabilities, new Blob(["notes"]), "e.txt")).resolves.toMatchObject({ sent: false });
    expect(sent).toHaveLength(3);
  });

  it("uploads every document again under a new ID and sends once more when the service no longer holds one, then marks them sent", async () => {
    const { target, sent } = uploads();
    const notes = prepared("00000000-0000-4000-8000-0000000000aa");
    const outcomes: TurnOutcome[] = [
      {
        status: "failed",
        reason: "refused",
        endedBy: "service",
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

  it("resolves a failed outcome when an upload again fails, keeps the handles' IDs and passes the send's signal to every upload", async () => {
    const firstID = "00000000-0000-4000-8000-0000000000a1";
    const secondID = "00000000-0000-4000-8000-0000000000a2";
    const answers = [
      new Response(JSON.stringify({ documentID: firstID, name: "notes.txt", mediaType: "text/plain", byteLength: 5, characters: 5, readable: true }), { status: 201 }),
      new Response(JSON.stringify({ error: "tooManyUnsentDocuments" }), { status: 409 }),
    ];
    const signals: (AbortSignal | undefined)[] = [];
    const calls: string[] = [];
    const upload = vi.fn(async (path: string, init: { method?: string; signal?: AbortSignal }) => {
      signals.push(init.signal);
      calls.push(`${init.method} ${path}`);
      return answers.shift() ?? new Response(null, { status: 204 });
    });
    const target = { transport: { send: upload } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
    const first = prepared(firstID);
    const second = prepared(secondID);
    const send = vi.fn(async (): Promise<TurnOutcome> => ({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 404, code: "documentNotFound" }));
    const signal = new AbortController().signal;
    expect(await sendWithDocuments(target, [first, second], send, signal)).toMatchObject({ status: "failed", httpStatus: 409, code: "tooManyUnsentDocuments" });
    expect(send).toHaveBeenCalledTimes(1);
    expect([first.documentID, second.documentID]).toEqual([firstID, secondID]);
    expect(signals).toEqual([signal, signal, undefined, undefined]);
    expect(calls.slice(2)).toEqual(calls.slice(0, 2).map((call) => call.replace(/^PUT /, "DELETE ")));
  });

  it("keeps a document unsent when the message is refused before the service takes it, and refuses a document of another Conversation", async () => {
    const { target } = uploads();
    const notes = prepared("00000000-0000-4000-8000-0000000000bb");
    expect(
      await sendWithDocuments(target, [notes], async () => ({
        status: "failed",
        reason: "refused",
        endedBy: "service",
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

  it("sends at most two uploads of a client at a time, and the next one once an upload ends", async () => {
    const releases: (() => void)[] = [];
    let running = 0;
    let highest = 0;
    const send = vi.fn(async (path: string) => {
      running += 1;
      highest = Math.max(highest, running);
      await new Promise<void>((release) => releases.push(release));
      running -= 1;
      return new Response(JSON.stringify({ documentID: path.split("/").at(-1), name: "a.txt", mediaType: "text/plain", byteLength: 1, characters: 1, readable: true }), { status: 201 });
    });
    const target = { transport: { send } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
    const documentIDs = ["00000000-0000-4000-8000-0000000000f1", "00000000-0000-4000-8000-0000000000f2", "00000000-0000-4000-8000-0000000000f3"];
    const uploaded = documentIDs.map((documentID) => uploadDocument(target, new Blob(["a"]), "a.txt", documentID));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    releases.shift()?.();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    for (const release of releases.splice(0)) {
      release();
    }
    await Promise.all(uploaded);
    expect(highest).toBe(2);
  });

  it("lets a waiting upload whose signal aborts leave at once, and gives a failed upload's slot to the next one", async () => {
    const answers: ((response: Response) => void)[] = [];
    const send = vi.fn((_path: string) => new Promise<Response>((answer) => answers.push(answer)));
    const target = { transport: { send } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
    const upload = (documentID: string, signal?: AbortSignal) => uploadDocument(target, new Blob(["a"]), "a.txt", documentID, signal);
    const first = upload("00000000-0000-4000-8000-0000000000f5");
    const second = upload("00000000-0000-4000-8000-0000000000f6");
    const leaving = new AbortController();
    const third = upload("00000000-0000-4000-8000-0000000000f7", leaving.signal);
    const fourth = upload("00000000-0000-4000-8000-0000000000f8");
    leaving.abort();
    await expect(third).rejects.toMatchObject({ reason: "aborted" });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    answers.shift()?.(new Response(JSON.stringify({ error: "tooManyUnsentDocuments" }), { status: 409 }));
    await expect(first).rejects.toMatchObject({ code: "tooManyUnsentDocuments" });
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2]?.[0]).toContain("0000000000f8");
    const described = (documentID: string) => new Response(JSON.stringify({ documentID, name: "a.txt", mediaType: "text/plain", byteLength: 1, characters: 1, readable: true }), { status: 201 });
    answers.shift()?.(described("00000000-0000-4000-8000-0000000000f6"));
    answers.shift()?.(described("00000000-0000-4000-8000-0000000000f8"));
    await Promise.all([second, fourth]);
    expect(target.uploads).toEqual({ running: 0, waiting: [] });
  });

  it("gives up on busy readers two minutes after the first attempt, however long each attempt takes", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50_000));
        return new Response(JSON.stringify({ error: "documentReaderBusy" }), { status: 429 });
      });
      const target = { transport: { send } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
      let settled: unknown;
      uploadDocument(target, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000f4").catch((error: unknown) => {
        settled = error;
      });
      await vi.advanceTimersByTimeAsync(200_000);
      expect(settled).toMatchObject({ code: "documentReaderBusy" });
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends nothing more when a wait for busy readers ends past the two minutes, as in a tab that slept", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(async () => new Response(JSON.stringify({ error: "documentReaderBusy" }), { status: 503 }));
      const target = { transport: { send } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
      let settled: unknown;
      uploadDocument(target, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000fa").catch((error: unknown) => {
        settled = error;
      });
      await vi.advanceTimersByTimeAsync(10);
      expect(send).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + 180_000);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toMatchObject({ code: "documentReaderBusy" });
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps sending an upload the service's readers refuse until a place frees, with a backoff of at most eight seconds", async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random").mockReturnValue(1);
    try {
      const times: number[] = [];
      const start = Date.now();
      const send = vi.fn(async () => {
        times.push(Date.now() - start);
        if (Date.now() - start < 30_000) {
          return new Response(JSON.stringify({ error: "documentReaderBusy" }), { status: 503 });
        }
        return new Response(JSON.stringify({ documentID: "00000000-0000-4000-8000-0000000000f9", name: "a.txt", mediaType: "text/plain", byteLength: 1, characters: 1, readable: true }), { status: 201 });
      });
      const target = { transport: { send } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
      const uploaded = uploadDocument(target, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000f9");
      await vi.advanceTimersByTimeAsync(40_000);
      await expect(uploaded).resolves.toMatchObject({ name: "a.txt" });
      expect(times).toEqual([0, 1_000, 3_000, 7_000, 15_000, 23_000, 31_000]);
      random.mockReturnValue(0);
      expect([busyDelay(3, undefined, 0), busyDelay(4, undefined, 0), busyDelay(10, undefined, 0)]).toEqual([4_000, 4_000, 4_000]);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("sends an upload the Assistant's reads refuse again at most three times, after an exponential backoff with jitter", async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random").mockReturnValue(1);
    try {
      const times: number[] = [];
      const send = vi.fn(async () => {
        times.push(Date.now());
        return new Response(JSON.stringify({ error: "assistantDocumentReaderBusy" }), { status: 429 });
      });
      const target = { transport: { send } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
      let settled: unknown;
      uploadDocument(target, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000f7").catch((error: unknown) => {
        settled = error;
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(settled).toMatchObject({ code: "assistantDocumentReaderBusy" });
      expect(times.slice(1).map((time, index) => time - (times[index] ?? 0))).toEqual([1_000, 2_000, 4_000]);
      random.mockReturnValue(0);
      expect([busyDelay(0, undefined, 0), busyDelay(1, undefined, 0), busyDelay(2, undefined, 0)]).toEqual([500, 1_000, 2_000]);
    } finally {
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("waits for the Assistant's reads until the time the service gives, and stops waiting on an abort", async () => {
    vi.useFakeTimers();
    try {
      const times: number[] = [];
      const answers = [
        new Response(JSON.stringify({ error: "assistantDocumentReaderBusy" }), { status: 429, headers: { "retry-after": "5" } }),
        new Response(JSON.stringify({ documentID: "00000000-0000-4000-8000-0000000000d1", name: "a.txt", mediaType: "text/plain", byteLength: 1, characters: 1, readable: true }), { status: 201 }),
      ];
      const send = vi.fn(async () => {
        times.push(Date.now());
        return answers.shift() ?? new Response(JSON.stringify({ error: "assistantDocumentReaderBusy" }), { status: 429, headers: { "retry-after": "5" } });
      });
      const target = { transport: { send } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
      const uploaded = uploadDocument(target, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000d1");
      await vi.advanceTimersByTimeAsync(4_900);
      expect(send).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(200);
      await expect(uploaded).resolves.toMatchObject({ name: "a.txt" });
      expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(5_000);
      const controller = new AbortController();
      const aborted = uploadDocument(target, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000d2", controller.signal).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(1_000);
      controller.abort();
      expect(await aborted).toMatchObject({ reason: "aborted" });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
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
      const target = { transport: { send } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
      const uploaded = uploadDocument(target, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000dd");
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(uploaded).resolves.toMatchObject({ name: "a.txt" });
      expect(send).toHaveBeenCalledTimes(3);
      const refused = vi.fn(async () => new Response(JSON.stringify({ error: "tooManyUnsentDocuments" }), { status: 409 }));
      await expect(uploadDocument({ ...target, transport: { send: refused } as unknown as Transport }, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000ee")).rejects.toMatchObject({ code: "tooManyUnsentDocuments" });
      expect(refused).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up at once when the Assistant took all the attachment bytes of its day, with the time the budget comes back", async () => {
    const retryAt = "2026-12-22T00:00:00.000Z";
    const exhausted = vi.fn(async () => new Response(JSON.stringify({ error: "attachmentBudgetExhausted", retryAt }), { status: 429, headers: { "retry-after": "3600" } }));
    const target = { transport: { send: exhausted } as unknown as Transport, assistantID: "a", conversationID, uploads: uploadSlots() };
    await expect(uploadDocument(target, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000f5")).rejects.toMatchObject({ reason: "refused", httpStatus: 429, code: "attachmentBudgetExhausted", retryAt });
    expect(exhausted).toHaveBeenCalledTimes(1);
    for (const body of [{ error: "attachmentBudgetExhausted", retryAt: "tomorrow" }, { error: "attachmentBudgetExhausted", retryAt: 1 }, { error: "attachmentBudgetExhausted" }]) {
      const send = vi.fn(async () => new Response(JSON.stringify(body), { status: 429 }));
      const failure = await uploadDocument({ ...target, transport: { send } as unknown as Transport }, new Blob(["a"]), "a.txt", "00000000-0000-4000-8000-0000000000f6").catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: "attachmentBudgetExhausted", retryAt: undefined });
    }
  });
});
