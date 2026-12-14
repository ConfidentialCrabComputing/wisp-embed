import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { json, knowledgeFile } from "./fixtures.js";
import {
  knowledgeService,
  renderScreen,
  requests,
  useKnowledgeTimers,
} from "./knowledgeHarness.js";

useKnowledgeTimers();

describe("Knowledge Base deletion", () => {
  it("asks before deleting, then re-reads the list after 204", async () => {
    const client = knowledgeService([knowledgeFile()]);
    renderScreen(client);
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete guide.md" }),
    );
    expect(screen.getByText("Delete guide.md?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(requests(client, "DELETE")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Delete guide.md" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByText("Deleted guide.md.")).toBeTruthy();
    expect(await screen.findByText("No files yet.")).toBeTruthy();
    expect(requests(client, "DELETE")).toHaveLength(1);
  });

  it("treats a 404 for the file as deleted and re-reads the list", async () => {
    const client = knowledgeService([knowledgeFile()], (request) => {
      if (request.method === "DELETE") {
        return json(404, { error: "knowledgeFileNotFound" });
      }
      return undefined;
    });
    renderScreen(client);
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete guide.md" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByText("Deleted guide.md.")).toBeTruthy();
    expect(requests(client, "GET")).toHaveLength(2);
  });

  it("reconciles an unknown deletion with the list: absent is deleted, present is not", async () => {
    const files = [
      knowledgeFile(),
      knowledgeFile({ fileID: "f2", name: "kept.md" }),
    ];
    const client = knowledgeService(files, (request) => {
      if (request.method !== "DELETE") {
        return undefined;
      }
      if (request.path.endsWith("/f1")) {
        files.splice(0, 1);
      }
      return { failure: "responseLost" };
    });
    renderScreen(client);
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete guide.md" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByText("Deleted guide.md.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete kept.md" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(
      await screen.findByText(
        "We could not confirm the deletion of kept.md. The file is still in the list: delete it again if you want to remove it.",
      ),
    ).toBeTruthy();
    expect(requests(client, "DELETE")).toHaveLength(2);
  });

  it("says when an unknown deletion cannot be checked, and shows other refusals", async () => {
    let deletions = 0;
    const client = knowledgeService([knowledgeFile()], (request) => {
      if (request.method === "DELETE") {
        deletions += 1;
        if (deletions === 1) {
          return { failure: "responseLost" };
        }
        return json(404, { error: "assistantNotFound" });
      }
      if (deletions === 1) {
        return json(503, { error: "memberAuthUnavailable" });
      }
      return undefined;
    });
    renderScreen(client);
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete guide.md" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(
      await screen.findByText(
        "We could not confirm whether guide.md was deleted, and the list could not be reloaded. Select Reload list to check.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete guide.md" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(
      await screen.findByText(
        "This Assistant no longer exists in this Organization.",
      ),
    ).toBeTruthy();
  });

  it("settles an unknown deletion on the next good read after the check failed", async () => {
    const files = [knowledgeFile()];
    let listFails = false;
    const client = knowledgeService(files, (request) => {
      if (request.method === "DELETE") {
        files.splice(0, 1);
        listFails = true;
        return { failure: "responseLost" };
      }
      if (listFails) {
        return { failure: "responseLost" };
      }
      return undefined;
    });
    renderScreen(client);
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete guide.md" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(
      await screen.findByText(
        /We could not confirm whether guide.md was deleted/,
      ),
    ).toBeTruthy();
    listFails = false;
    fireEvent.click(screen.getByRole("button", { name: "Reload list" }));
    expect(await screen.findByText("Deleted guide.md.")).toBeTruthy();
    expect(screen.queryByText(/We could not confirm/)).toBeNull();
    expect(await screen.findByText("No files yet.")).toBeTruthy();
  });
});
