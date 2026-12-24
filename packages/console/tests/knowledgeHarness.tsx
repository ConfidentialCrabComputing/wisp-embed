import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { useState } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import { EditorDock } from "../src/editorDock.js";
import type { Notice } from "../src/editorDock.js";
import { KnowledgeBaseScreen } from "../src/knowledgeBaseScreen.js";
import { createManagementAPI } from "../src/managementAPI.js";
import type { KnowledgeFile, KnowledgeUpload, ManagementAPI } from "../src/managementAPI.js";
import { RefreshButton, RefreshProvider } from "../src/refresh.js";
import { fakeClient, json, knowledgeFile } from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

export type Handler = (request: ManagementRequest) => Answer | undefined;

export const contentMarker = "Secret-Passage-Content-41a9";

export function useKnowledgeTimers(): void {
  beforeEach(() => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ["setTimeout", "clearTimeout"],
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });
}

export function knowledgeService(
  files: KnowledgeFile[],
  override: Handler = () => undefined,
): FakeClient {
  return fakeClient((request) => {
    const answer = override(request);
    if (answer) {
      return answer;
    }
    const fileID = request.path.split("/files/")[1] ?? "";
    if (request.method === "PUT") {
      const body = request.body as KnowledgeUpload;
      const stored = knowledgeFile({
        fileID,
        name: body.name,
        bytes: body.content.length,
        state: "indexing",
      });
      files.unshift(stored);
      return json(202, stored);
    }
    if (request.method === "DELETE") {
      const index = files.findIndex((file) => file.fileID === fileID);
      if (index < 0) {
        return json(404, { error: "knowledgeFileNotFound" });
      }
      files.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    return json(200, { revision: 1, files: [...files] });
  });
}

function KnowledgePage({ api, assistantID }: { api: ManagementAPI; assistantID: string }) {
  const [notice, setNotice] = useState<Notice>();
  return (
    <>
      <RefreshButton />
      <KnowledgeBaseScreen api={api} assistantID={assistantID} onNotice={setNotice} />
      <EditorDock notice={notice} onDismiss={() => setNotice(undefined)} />
    </>
  );
}

export function renderScreen(client: FakeClient, assistantID = "a1") {
  return render(
    <RefreshProvider>
      <KnowledgePage api={createManagementAPI(client)} assistantID={assistantID} />
    </RefreshProvider>,
  );
}

export function confirmDeletion(): void {
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
}

export function requests(
  client: FakeClient,
  method: string,
): ManagementRequest[] {
  return client.requests.filter((request) => request.method === method);
}

export function choose(...files: File[]): void {
  fireEvent.change(screen.getByLabelText("Files to upload"), { target: { files } });
}

export function chooseText(name: string, content: string): void {
  choose(new File([content], name));
}

export async function tick(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}
