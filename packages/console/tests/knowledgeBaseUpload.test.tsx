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
  chooseAndWait,
  knowledgeService,
  renderScreen,
  requests,
  tick,
  uploadButton,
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
    await screen.findByText("No files yet.");
    choose("report.pdf", "%PDF", "application/pdf");
    expect(await screen.findByText(unsupportedFormat)).toBeTruthy();
    choose("big.txt", "x".repeat(maxFileBytes + 1));
    expect(await screen.findByText(fileTooLarge)).toBeTruthy();
    expect(uploadButton().disabled).toBe(true);
    expect(requests(client, "PUT")).toEqual([]);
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
    await screen.findByText("No files yet.");
    for (const expected of [
      unsupportedFormat,
      fileTooLarge,
      knowledgeBaseFull,
      "The service refused the file. The name must be 1 to 255 characters without NUL",
    ]) {
      await chooseAndWait("notes.txt", "text");
      fireEvent.click(uploadButton());
      expect(await screen.findByText(expected)).toBeTruthy();
    }
    expect(requests(client, "PUT")).toHaveLength(4);
  });

  it("sends one request when Upload is clicked twice quickly", async () => {
    const client = knowledgeService([]);
    renderScreen(client);
    await screen.findByText("No files yet.");
    await chooseAndWait("notes.txt", "text");
    const button = uploadButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByText("Uploaded notes.txt. The service is indexing it.");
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
    await screen.findByText("No files yet.");
    await chooseAndWait("notes.txt", "text");
    fireEvent.click(uploadButton());
    expect(
      await screen.findByText("The service confirmed the upload of notes.txt."),
    ).toBeTruthy();
    expect(requests(client, "PUT")).toHaveLength(1);
    expect(screen.getByText("Indexing")).toBeTruthy();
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
    await screen.findByText("No files yet.");
    await chooseAndWait("notes.txt", "text");
    fireEvent.click(uploadButton());
    expect(await screen.findByText(uploadNotStored)).toBeTruthy();
    await tick(pollMs * 2);
    expect(requests(client, "PUT")).toHaveLength(1);
    fireEvent.click(uploadButton("Upload again"));
    await screen.findByText("Uploaded notes.txt. The service is indexing it.");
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
    await screen.findByText("No files yet.");
    await chooseAndWait("first.txt", "one");
    fireEvent.click(uploadButton());
    await screen.findByText(uploadNotStored);
    choose("second.txt", "two");
    await waitFor(() => expect(uploadButton().disabled).toBe(false));
    fireEvent.click(uploadButton());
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
    await screen.findByText("No files yet.");
    await chooseAndWait("notes.txt", "text");
    fireEvent.click(uploadButton());
    expect(await screen.findByText(uploadUnresolved)).toBeTruthy();
    expect(
      (screen.getByLabelText("Files to upload") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(uploadButton().disabled).toBe(true);
    expect(screen.getByText("The list could not be refreshed.")).toBeTruthy();
    listFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(
      await screen.findByText("The service confirmed the upload of notes.txt."),
    ).toBeTruthy();
    expect(requests(client, "PUT")).toHaveLength(1);
  });

  it("says when the browser cannot read the file, and sends nothing", async () => {
    const client = knowledgeService([]);
    renderScreen(client);
    await screen.findByText("No files yet.");
    const file = new File(["text"], "locked.txt");
    Object.defineProperty(file, "arrayBuffer", {
      value: () =>
        Promise.reject(new DOMException("Locked", "NotReadableError")),
    });
    fireEvent.change(screen.getByLabelText("Files to upload"), {
      target: { files: [file] },
    });
    expect(await screen.findByText(unreadableFile)).toBeTruthy();
    expect(uploadButton().disabled).toBe(true);
    expect(requests(client, "PUT")).toEqual([]);
  });

  it("uploads only the latest selection when an earlier one is slower to read", async () => {
    const client = knowledgeService([]);
    renderScreen(client);
    await screen.findByText("No files yet.");
    const slow = deferred<ArrayBuffer>();
    const first = new File(["first"], "first.txt");
    Object.defineProperty(first, "arrayBuffer", { value: () => slow.promise });
    fireEvent.change(screen.getByLabelText("Files to upload"), {
      target: { files: [first] },
    });
    await chooseAndWait("second.txt", "second");
    slow.resolve(new TextEncoder().encode("first").buffer);
    await tick(10);
    fireEvent.click(uploadButton());
    await screen.findByText("Uploaded second.txt. The service is indexing it.");
    expect(requests(client, "PUT").map((request) => request.body)).toEqual([
      { name: "second.txt", mediaType: "text/plain", content: "second" },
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
    await screen.findByText("No files yet.");
    await chooseAndWait("notes.txt", "text");
    fireEvent.click(uploadButton());
    await waitFor(() => expect(requests(client, "GET")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Reload list" }));
    await waitFor(() => within(filesTable()).getByText("notes.txt"));
    stale.resolve(json(200, { revision: 0, files: [] }));
    expect(
      await screen.findByText("The service confirmed the upload of notes.txt."),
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
    await screen.findByText("No files yet.");
    await chooseAndWait("notes.txt", "text");
    fireEvent.click(uploadButton());
    expect(await screen.findByText("Indexing")).toBeTruthy();
    expect(within(filesTable()).getByText("notes.txt")).toBeTruthy();
    files[0] = { ...(files[0] as KnowledgeFile), state: "indexed" };
    await tick(pollMs);
    expect(await screen.findByText("Indexed")).toBeTruthy();
  });
  it("uploads several chosen files one after another, and skips the ones refused locally", async () => {
    const client = knowledgeService([]);
    renderScreen(client);
    await screen.findByText("No files yet.");
    fireEvent.change(screen.getByLabelText("Files to upload"), {
      target: {
        files: [
          new File(["one"], "one.txt"),
          new File(["%PDF"], "report.pdf", { type: "application/pdf" }),
          new File(["# two"], "two.md"),
        ],
      },
    });
    expect(await screen.findByText("3 files chosen")).toBeTruthy();
    expect(screen.getByText(unsupportedFormat)).toBeTruthy();
    fireEvent.click(uploadButton());
    await screen.findByText("Uploaded two.md. The service is indexing it.");
    expect(
      screen.getByText("Uploaded one.txt. The service is indexing it."),
    ).toBeTruthy();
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
    await screen.findByText("No files yet.");
    fireEvent.change(screen.getByLabelText("Files to upload"), {
      target: {
        files: ["full.txt", "kept.txt", "lost.txt", "fine.txt"].map(
          (name) => new File(["text"], name),
        ),
      },
    });
    await waitFor(() => expect(uploadButton().disabled).toBe(false));
    fireEvent.click(uploadButton());
    expect(await screen.findByText(uploadNotStored)).toBeTruthy();
    expect(screen.getByText(knowledgeBaseFull)).toBeTruthy();
    expect(
      screen.getByText("The service confirmed the upload of kept.txt."),
    ).toBeTruthy();
    expect(
      screen.getByText("Uploaded fine.txt. The service is indexing it."),
    ).toBeTruthy();
    const sent = requests(client, "PUT");
    expect(sent).toHaveLength(4);
    fireEvent.click(uploadButton("Upload again"));
    await screen.findByText("Uploaded lost.txt. The service is indexing it.");
    const again = requests(client, "PUT");
    expect(again).toHaveLength(5);
    expect(again[4]?.path).toBe(sent[2]?.path);
  });
});
