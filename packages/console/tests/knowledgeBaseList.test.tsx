import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { pollMs } from "../src/knowledgeBaseScreen.js";
import type { KnowledgeFile } from "../src/managementAPI.js";
import { deferred, json, knowledgeFile } from "./fixtures.js";
import {
  chooseText,
  contentMarker,
  knowledgeService,
  renderScreen,
  requests,
  tick,
  useKnowledgeTimers,
} from "./knowledgeHarness.js";

useKnowledgeTimers();

describe("the Knowledge Base list", () => {
  it("lists name, size, upload time and state, never the content, and offers only deletion for a failed file", async () => {
    renderScreen(
      knowledgeService([
        knowledgeFile(),
        knowledgeFile({
          fileID: "f2",
          name: "broken.html",
          state: "failed",
          bytes: 300,
        }),
      ]),
    );
    const table = await screen.findByRole("table", {
      name: "Knowledge Base files",
    });
    expect(within(table).getByText("guide.md")).toBeTruthy();
    expect(table.textContent).toContain("2.0 KB");
    expect(within(table).getByText("Ready")).toBeTruthy();
    expect(within(table).getByText("Could not be read")).toBeTruthy();
    expect(table.querySelectorAll("time")).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Delete broken.html" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
    expect(
      screen.getByRole("region", { name: "Knowledge Base" }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain(contentMarker);
  });

  it("shows the passages of each indexed file, marks an indexed file without passages, and keeps the other states", async () => {
    renderScreen(
      knowledgeService([
        knowledgeFile({ passageCount: 1_250 }),
        knowledgeFile({ fileID: "f2", name: "scan.html", passageCount: 0 }),
        knowledgeFile({ fileID: "f3", name: "new.md", state: "indexing", passageCount: 0 }),
        knowledgeFile({ fileID: "f4", name: "broken.html", state: "failed", passageCount: 0 }),
      ]),
    );
    const table = await screen.findByRole("table", {
      name: "Knowledge Base files",
    });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual(["File", "State", "Actions"]);
    const rowOf = (name: string) => within(table).getByText(name).closest("tr")?.textContent;
    expect(rowOf("guide.md")).toContain("1,250 passages");
    expect(rowOf("scan.html")).toContain("No text found");
    expect(rowOf("scan.html")).toContain("The Assistant cannot use this file.");
    expect(rowOf("new.md")).not.toContain("passage");
    expect(rowOf("broken.html")).not.toContain("passage");
    expect(within(table).getAllByText("Ready")).toHaveLength(1);
    expect(within(table).getByText("Reading…")).toBeTruthy();
    expect(within(table).getByText("Could not be read")).toBeTruthy();
  });

  it("uploads one file with a fresh fileID, then polls every 2 seconds until it is indexed", async () => {
    const files: KnowledgeFile[] = [];
    const client = knowledgeService(files);
    renderScreen(client);
    expect(await screen.findByText("No files yet")).toBeTruthy();
    chooseText("notes.md", `# Notes\n${contentMarker}`);
    expect(
      await screen.findByText("Added notes.md."),
    ).toBeTruthy();
    const [put] = requests(client, "PUT");
    expect(put?.path).toMatch(
      /^\/v1\/assistants\/a1\/knowledge-base\/files\/[0-9a-f-]{36}$/,
    );
    expect(put?.body).toEqual({
      name: "notes.md",
      mediaType: "text/markdown",
      content: `# Notes\n${contentMarker}`,
    });
    expect(await screen.findByText("Reading…")).toBeTruthy();
    expect(document.body.textContent).not.toContain(contentMarker);
    const reads = requests(client, "GET").length;
    await tick(pollMs - 500);
    expect(requests(client, "GET")).toHaveLength(reads);
    files[0] = { ...(files[0] as KnowledgeFile), state: "indexed" };
    await tick(500);
    expect(await screen.findByText("Ready")).toBeTruthy();
    expect(requests(client, "GET")).toHaveLength(reads + 1);
    await tick(pollMs * 3);
    expect(requests(client, "GET")).toHaveLength(reads + 1);
  });

  it("never lets an older read overwrite a newer one", async () => {
    const first = deferred<Response>();
    let calls = 0;
    const client = knowledgeService([knowledgeFile()], (request) => {
      if (request.method === "GET") {
        calls += 1;
        if (calls === 1) {
          return first.promise;
        }
      }
      return undefined;
    });
    renderScreen(client);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Ready")).toBeTruthy();
    first.resolve(
      json(200, { revision: 0, files: [knowledgeFile({ state: "indexing" })] }),
    );
    await tick(pollMs * 2);
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.queryByText("Reading…")).toBeNull();
    expect(requests(client, "GET")).toHaveLength(2);
  });

  it("keeps the last list when a poll gets no answer and polls again", async () => {
    const files = [knowledgeFile({ state: "indexing" })];
    let fail = false;
    const client = knowledgeService(files, (request) => {
      if (request.method === "GET" && fail) {
        fail = false;
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderScreen(client);
    expect(await screen.findByText("Reading…")).toBeTruthy();
    fail = true;
    await tick(pollMs);
    expect(
      await screen.findByText("The list could not be refreshed."),
    ).toBeTruthy();
    expect(screen.getByText("guide.md")).toBeTruthy();
    files[0] = knowledgeFile({ state: "indexed" });
    await tick(pollMs);
    expect(await screen.findByText("Ready")).toBeTruthy();
    expect(screen.queryByText("The list could not be refreshed.")).toBeNull();
    expect(requests(client, "GET")).toHaveLength(3);
  });

  it("stops polling and shows the refusal when a poll is refused, also with a list shown", async () => {
    const files = [knowledgeFile({ state: "indexing" })];
    let refuse = false;
    const client = knowledgeService(files, (request) => {
      if (request.method === "GET" && refuse) {
        return json(404, { error: "assistantNotFound" });
      }
      return undefined;
    });
    renderScreen(client);
    expect(await screen.findByText("Reading…")).toBeTruthy();
    refuse = true;
    await tick(pollMs);
    expect(
      await screen.findByText(
        "This Assistant no longer exists in this Organization.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("guide.md")).toBeTruthy();
    await tick(pollMs * 3);
    expect(requests(client, "GET")).toHaveLength(2);
  });

  it("keeps polling after a transient refusal and shows it meanwhile", async () => {
    const files = [knowledgeFile({ state: "indexing" })];
    const refusals = [
      json(503, { error: "memberAuthUnavailable" }),
      json(502, {}),
    ];
    const client = knowledgeService(files, (request) => {
      if (request.method === "GET" && requests(client, "GET").length > 1) {
        return refusals.shift();
      }
      return undefined;
    });
    renderScreen(client);
    expect(await screen.findByText("Reading…")).toBeTruthy();
    await tick(pollMs);
    expect(
      await screen.findByText(
        "Sign-in verification is unavailable right now. Try again shortly.",
      ),
    ).toBeTruthy();
    await tick(pollMs);
    expect(
      await screen.findByText("The service refused the request (failed)."),
    ).toBeTruthy();
    files[0] = knowledgeFile({ state: "indexed" });
    await tick(pollMs);
    expect(await screen.findByText("Ready")).toBeTruthy();
    expect(requests(client, "GET")).toHaveLength(4);
  });

  it("explains a refused first read", async () => {
    renderScreen(
      knowledgeService([], () => json(404, { error: "assistantNotFound" })),
    );
    expect(
      await screen.findByText(
        "This Assistant no longer exists in this Organization.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("The files could not be loaded.")).toBeTruthy();
  });

  it("stops polling and drops pending results once it is unmounted", async () => {
    const pending = deferred<Response>();
    const files = [knowledgeFile({ state: "indexing" })];
    const client = knowledgeService(files, (request) => {
      if (request.method === "PUT") {
        return pending.promise;
      }
      return undefined;
    });
    const view = renderScreen(client);
    await screen.findByText("Reading…");
    chooseText("notes.txt", "text");
    await waitFor(() => expect(requests(client, "PUT")).toHaveLength(1));
    view.unmount();
    pending.resolve(
      json(202, knowledgeFile({ fileID: "f9", state: "indexing" })),
    );
    await tick(pollMs * 3);
    expect(requests(client, "GET")).toHaveLength(1);
  });

  it("keeps a refused read apart from the upload message, and clears it after the next good read", async () => {
    const files: KnowledgeFile[] = [];
    let refuse = false;
    const client = knowledgeService(files, (request) => {
      if (request.method === "GET" && refuse) {
        refuse = false;
        return json(503, { error: "memberAuthUnavailable" });
      }
      return undefined;
    });
    renderScreen(client);
    await screen.findByText("No files yet");
    refuse = true;
    chooseText("notes.txt", "text");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "Sign-in verification is unavailable right now. Try again shortly.",
    );
    expect(
      screen.getByText("Added notes.txt."),
    ).toBeTruthy();
    await tick(pollMs);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(
      screen.getByText("Added notes.txt."),
    ).toBeTruthy();
  });
});
