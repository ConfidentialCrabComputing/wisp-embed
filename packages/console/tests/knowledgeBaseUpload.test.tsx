import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { pollMs } from "../src/knowledgeBaseScreen.js";
import {
  fileTooLarge,
  knowledgeBaseFull,
  maxFileBytes,
  unreadableFile,
  unsupportedFormat,
  uploadNotStored,
  uploadUnresolved,
} from "../src/knowledgeUpload.js";
import type { KnowledgeFile } from "../src/managementAPI.js";
import { deferred, json, knowledgeFile } from "./fixtures.js";
import type { Answer } from "./fixtures.js";
import {
  choose,
  chooseText,
  knowledgeService,
  renderScreen,
  requests,
  tick,
  useKnowledgeTimers,
} from "./knowledgeHarness.js";

useKnowledgeTimers();

function filesTable(): HTMLElement {
  return screen.getByRole("table", { name: "Knowledge Base files" });
}

describe("Knowledge Base uploads", () => {
  it("refuses other formats and files over 5 MB locally, without a request", async () => {
    const client = knowledgeService([]);
    renderScreen(client);
    await screen.findByText("No files yet");
    choose(new File(["%PDF"], "report.pdf", { type: "application/pdf" }));
    expect(await screen.findByText(unsupportedFormat)).toBeTruthy();
    chooseText("big.txt", "x".repeat(maxFileBytes + 1));
    expect(await screen.findByText(fileTooLarge)).toBeTruthy();
    expect(requests(client, "PUT")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Hide big.txt" }));
    expect(screen.queryByText(fileTooLarge)).toBeNull();
  });

  it("shows the service's format, size, full Knowledge Base and field refusals", async () => {
    const answers = [
      json(415, { error: "unsupportedFormat" }),
      json(413, { error: "fileTooLarge" }),
      json(409, { error: "knowledgeBaseFull" }),
      json(400, {
        error: "invalidRequest",
        issues: [
          {
            path: "name",
            message: "The name must be 1 to 255 characters without NUL",
          },
        ],
      }),
    ];
    const client = knowledgeService([], (request) => {
      if (request.method === "PUT") {
        return answers.shift();
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("No files yet");
    for (const expected of [
      unsupportedFormat,
      fileTooLarge,
      knowledgeBaseFull,
      "The service refused the file. The name must be 1 to 255 characters without NUL",
    ]) {
      chooseText("notes.txt", "text");
      expect(await screen.findByText(expected)).toBeTruthy();
    }
    expect(requests(client, "PUT")).toHaveLength(4);
  });

  it("sends the files dropped on the zone, once", async () => {
    const client = knowledgeService([]);
    renderScreen(client);
    await screen.findByText("No files yet");
    const zone = screen.getByText("Drop files here").closest("label") as HTMLElement;
    const drop = { dataTransfer: { files: [new File(["text"], "notes.txt")] } };
    fireEvent.drop(zone, drop);
    fireEvent.drop(zone, drop);
    await screen.findByText("Added notes.txt.");
    expect(requests(client, "PUT")).toHaveLength(1);
  });

  it("re-reads the list after an unknown upload and accepts it when the file is listed, without sending again", async () => {
    const files: KnowledgeFile[] = [];
    const client = knowledgeService(files, (request) => {
      if (request.method === "PUT") {
        files.push(
          knowledgeFile({
            fileID: request.path.split("/files/")[1],
            name: "notes.txt",
            state: "indexing",
          }),
        );
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("No files yet");
    chooseText("notes.txt", "text");
    expect(
      await screen.findByText("Added notes.txt."),
    ).toBeTruthy();
    expect(requests(client, "PUT")).toHaveLength(1);
    expect(screen.getByText("Reading…")).toBeTruthy();
  });

  it("offers an explicit retry with the same fileID when the unknown upload is not listed", async () => {
    let lose = true;
    const client = knowledgeService([], (request) => {
      if (request.method === "PUT" && lose) {
        lose = false;
        return { failure: "streamBroken" };
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("No files yet");
    chooseText("notes.txt", "text");
    expect(await screen.findByText(uploadNotStored)).toBeTruthy();
    await tick(pollMs * 2);
    expect(requests(client, "PUT")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Send notes.txt again" }));
    await screen.findByText("Added notes.txt.");
    const [first, second] = requests(client, "PUT");
    expect(second?.path).toBe(first?.path);
  });

  it("gives a newly selected file a new fileID after an unconfirmed upload", async () => {
    const client = knowledgeService([], (request) => {
      if (request.method === "PUT") {
        return { failure: "requestRejected" };
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("No files yet");
    chooseText("first.txt", "one");
    await screen.findByText(uploadNotStored);
    chooseText("second.txt", "two");
    await waitFor(() => expect(requests(client, "PUT")).toHaveLength(2));
    const [first, second] = requests(client, "PUT");
    expect(second?.path).not.toBe(first?.path);
  });

  it("keeps an unknown upload unresolved while the list cannot be read, and checks again on request", async () => {
    let listFails = false;
    const files: KnowledgeFile[] = [];
    const client = knowledgeService(files, (request) => {
      if (request.method === "PUT") {
        files.push(
          knowledgeFile({
            fileID: request.path.split("/files/")[1],
            name: "notes.txt",
          }),
        );
        listFails = true;
        return { failure: "responseLost" };
      }
      if (request.method === "GET" && listFails) {
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("No files yet");
    chooseText("notes.txt", "text");
    expect(await screen.findByText(uploadUnresolved)).toBeTruthy();
    expect(
      (screen.getByLabelText("Files to upload") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(screen.getByText("The list could not be refreshed.")).toBeTruthy();
    listFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Check notes.txt again" }));
    expect(
      await screen.findByText("Added notes.txt."),
    ).toBeTruthy();
    expect(requests(client, "PUT")).toHaveLength(1);
  });

  it("says when the browser cannot read the file, and sends nothing", async () => {
    const client = knowledgeService([]);
    renderScreen(client);
    await screen.findByText("No files yet");
    const file = new File(["text"], "locked.txt");
    Object.defineProperty(file, "arrayBuffer", {
      value: () =>
        Promise.reject(new DOMException("Locked", "NotReadableError")),
    });
    fireEvent.change(screen.getByLabelText("Files to upload"), {
      target: { files: [file] },
    });
    expect(await screen.findByText(unreadableFile)).toBeTruthy();
    expect(requests(client, "PUT")).toEqual([]);
  });

  it("takes no other file while it reads and sends the chosen one", async () => {
    const client = knowledgeService([]);
    renderScreen(client);
    await screen.findByText("No files yet");
    const slow = deferred<ArrayBuffer>();
    const first = new File(["first"], "first.txt");
    Object.defineProperty(first, "arrayBuffer", { value: () => slow.promise });
    choose(first);
    const input = screen.getByLabelText("Files to upload") as HTMLInputElement;
    expect(input.disabled).toBe(true);
    chooseText("second.txt", "second");
    slow.resolve(new TextEncoder().encode("first").buffer);
    await screen.findByText("Added first.txt.");
    expect(input.disabled).toBe(false);
    expect(requests(client, "PUT").map((request) => request.body)).toEqual([
      { name: "first.txt", mediaType: "text/plain", content: "first" },
    ]);
  });

  it("ignores a superseded list read when it reconciles an unknown upload", async () => {
    const files: KnowledgeFile[] = [];
    const stale = deferred<Response>();
    let afterUpload = false;
    const client = knowledgeService(files, (request) => {
      if (request.method === "PUT") {
        files.push(
          knowledgeFile({
            fileID: request.path.split("/files/")[1],
            name: "notes.txt",
          }),
        );
        afterUpload = true;
        return { failure: "responseLost" };
      }
      if (request.method === "GET" && afterUpload) {
        afterUpload = false;
        return stale.promise;
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("No files yet");
    chooseText("notes.txt", "text");
    await waitFor(() => expect(requests(client, "GET")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => within(filesTable()).getByText("notes.txt"));
    stale.resolve(json(200, { revision: 0, files: [] }));
    expect(
      await screen.findByText("Added notes.txt."),
    ).toBeTruthy();
    expect(screen.queryByText(uploadNotStored)).toBeNull();
    expect(requests(client, "PUT")).toHaveLength(1);
  });

  it("shows the uploaded file as indexing and keeps polling when the next read is lost", async () => {
    const files: KnowledgeFile[] = [];
    let loseRead = false;
    const client = knowledgeService(files, (request) => {
      if (request.method === "PUT") {
        loseRead = true;
        return undefined;
      }
      if (request.method === "GET" && loseRead) {
        loseRead = false;
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("No files yet");
    chooseText("notes.txt", "text");
    expect(await screen.findByText("Reading…")).toBeTruthy();
    expect(within(filesTable()).getByText("notes.txt")).toBeTruthy();
    files[0] = { ...(files[0] as KnowledgeFile), state: "indexed" };
    await tick(pollMs);
    expect(await screen.findByText("Ready")).toBeTruthy();
  });
  it("uploads several chosen files one after another, and skips the ones refused locally", async () => {
    const client = knowledgeService([]);
    renderScreen(client);
    await screen.findByText("No files yet");
    fireEvent.change(screen.getByLabelText("Files to upload"), {
      target: {
        files: [
          new File(["one"], "one.txt"),
          new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
          new File(["# two"], "two.md"),
        ],
      },
    });
    expect(await screen.findByText(unsupportedFormat)).toBeTruthy();
    await screen.findByText("Added 2 files.");
    expect(requests(client, "PUT").map((request) => request.body)).toEqual([
      { name: "one.txt", mediaType: "text/plain", content: "one" },
      { name: "two.md", mediaType: "text/markdown", content: "# two" },
    ]);
  });

  it("goes on after a refused file, reads the list for the unknown ones, and sends again only the missing one", async () => {
    const files: KnowledgeFile[] = [];
    const answers = new Map<string, () => Answer>(
      Object.entries({
        "full.txt": () => json(409, { error: "knowledgeBaseFull" }),
        "kept.txt": () => ({ failure: "responseLost" }),
        "lost.txt": () => ({ failure: "streamBroken" }),
      }),
    );
    const client = knowledgeService(files, (request) => {
      if (request.method !== "PUT") {
        return undefined;
      }
      const { name } = request.body as { name: string };
      const answer = answers.get(name);
      answers.delete(name);
      if (name === "kept.txt") {
        files.push(
          knowledgeFile({ fileID: request.path.split("/files/")[1], name }),
        );
      }
      return answer?.();
    });
    renderScreen(client);
    await screen.findByText("No files yet");
    fireEvent.change(screen.getByLabelText("Files to upload"), {
      target: {
        files: ["full.txt", "kept.txt", "lost.txt", "fine.txt"].map(
          (name) => new File(["text"], name),
        ),
      },
    });
    expect(await screen.findByText(uploadNotStored)).toBeTruthy();
    expect(screen.getByText(knowledgeBaseFull)).toBeTruthy();
    expect(await screen.findByText("Added 2 files.")).toBeTruthy();
    expect(within(filesTable()).getByText("kept.txt")).toBeTruthy();
    expect(within(filesTable()).getByText("fine.txt")).toBeTruthy();
    const sent = requests(client, "PUT");
    expect(sent).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Send lost.txt again" }));
    await screen.findByText("Added lost.txt.");
    const again = requests(client, "PUT");
    expect(again).toHaveLength(5);
    expect(again[4]?.path).toBe(sent[2]?.path);
  });
});
