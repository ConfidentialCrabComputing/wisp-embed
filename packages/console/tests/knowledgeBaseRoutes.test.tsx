import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { pollMs } from "../src/knowledgeBaseScreen.js";
import { deferred, json, knowledgeFile } from "./fixtures.js";
import {
  knowledgeReads,
  renderAt,
  service,
  tick,
  useWorkspaceTimers,
} from "./workspaceHarness.js";

useWorkspaceTimers();

describe("the Knowledge Base inside the Assistant workspace", () => {
  it("shows only the files on the Knowledge Base path, and none for a new Assistant", async () => {
    renderAt(service({ a2: [knowledgeFile({ name: "pricing.md" })] }), {
      view: "knowledgeBase",
      assistantID: "a2",
    });
    expect(await screen.findByText("pricing.md")).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Assistant" })).toBeNull();
    expect(screen.getByRole("button", { name: "Knowledge" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "New Assistant" }));
    await screen.findByRole("heading", { name: "New Assistant" });
    expect(screen.queryByRole("region", { name: "Knowledge Base" })).toBeNull();
  });

  it("keeps an upload going while the Member looks at another tab", async () => {
    const upload = deferred<Response>();
    const files: Record<string, ReturnType<typeof knowledgeFile>[]> = { a1: [] };
    const client = service(files, (request) => {
      if (request.method === "PUT") {
        return upload.promise;
      }
      return undefined;
    });
    const { go } = renderAt(client, { view: "knowledgeBase", assistantID: "a1" });
    await screen.findByText("No files yet");
    fireEvent.change(screen.getByLabelText("Files to upload"), { target: { files: [new File(["text"], "notes.txt")] } });
    await screen.findByText("Sending…");
    go({ view: "settings", assistantID: "a1" });
    const stored = knowledgeFile({ name: "notes.txt" });
    files.a1 = [stored];
    upload.resolve(json(202, stored));
    expect(await screen.findByText("Added notes.txt.")).toBeTruthy();
    go({ view: "knowledgeBase", assistantID: "a1" });
    expect(within(screen.getByRole("table", { name: "Knowledge Base files" })).getByText("notes.txt")).toBeTruthy();
  });

  it("selects the Assistant of a deep link and keeps the list as navigation", async () => {
    const { navigate } = renderAt(
      service({ a2: [knowledgeFile({ name: "pricing.md" })] }),
      { view: "knowledgeBase", assistantID: "a2" },
    );
    expect(
      await screen.findByRole("heading", { name: "Sales" }),
    ).toBeTruthy();
    expect(screen.getByRole("region", { name: "Knowledge Base" })).toBeTruthy();
    expect(await screen.findByText("pricing.md")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Assistants" });
    await waitFor(() =>
      expect(
        within(list)
          .getByText("Sales")
          .closest("button")
          ?.getAttribute("aria-current"),
      ).toBe("true"),
    );
    fireEvent.click(within(list).getByText("Support"));
    expect(navigate).toHaveBeenLastCalledWith({
      view: "knowledgeBase",
      assistantID: "a1",
    });
    expect(
      await screen.findByRole("heading", { name: "Support" }),
    ).toBeTruthy();
  });

  it("stops polling when the Member leaves the Assistants view", async () => {
    const client = service({ a1: [knowledgeFile({ state: "indexing" })] });
    const { go } = renderAt(client, {
      view: "knowledgeBase",
      assistantID: "a1",
    });
    await screen.findByText("Reading…");
    await tick(pollMs);
    await waitFor(() => expect(knowledgeReads(client, "a1")).toBe(2));
    go({ view: "apiKeys" });
    await tick(pollMs * 3);
    expect(knowledgeReads(client, "a1")).toBe(2);
  });

  it("never lets Assistant A's pending read, upload or deletion touch Assistant B", async () => {
    const read = deferred<Response>();
    const upload = deferred<Response>();
    const deletion = deferred<Response>();
    let reads = 0;
    const client = service(
      {
        a1: [knowledgeFile({ name: "a-file.md", state: "indexing" })],
        a2: [knowledgeFile({ fileID: "f2", name: "b-file.md" })],
      },
      (request) => {
        if (!request.path.startsWith("/v1/assistants/a1/")) {
          return undefined;
        }
        if (request.method === "PUT") {
          return upload.promise;
        }
        if (request.method === "DELETE") {
          return deletion.promise;
        }
        reads += 1;
        if (reads === 2) {
          return read.promise;
        }
        return undefined;
      },
    );
    const { go } = renderAt(client, {
      view: "knowledgeBase",
      assistantID: "a1",
    });
    await screen.findByText("a-file.md");
    fireEvent.change(screen.getByLabelText("Files to upload"), {
      target: { files: [new File(["text"], "a-upload.txt")] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete a-file.md" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    await tick(pollMs);
    await waitFor(() => expect(reads).toBe(2));
    go({ view: "knowledgeBase", assistantID: "a2" });
    expect(await screen.findByText("b-file.md")).toBeTruthy();
    read.resolve(
      json(200, { revision: 1, files: [knowledgeFile({ name: "a-late.md" })] }),
    );
    upload.resolve(json(202, knowledgeFile({ state: "indexing" })));
    deletion.resolve(new Response(null, { status: 204 }));
    await tick(pollMs * 2);
    expect(screen.queryByText("a-late.md")).toBeNull();
    expect(screen.queryByText("a-file.md")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("heading", { name: "Sales" })).toBeTruthy();
    expect(reads).toBe(2);
  });
});
