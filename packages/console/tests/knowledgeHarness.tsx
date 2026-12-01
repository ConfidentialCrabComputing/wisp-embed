import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { KnowledgeBaseScreen } from "../src/knowledgeBaseScreen.js";
import { createManagementAPI } from "../src/managementAPI.js";
import type { KnowledgeFile, KnowledgeUpload } from "../src/managementAPI.js";
import { fakeClient, json, knowledgeFile } from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

export type Handler = (request: ManagementRequest) => Answer | undefined;

export const contentMarker = "Secret-Passage-Content-41a9";

export function useKnowledgeTimers(): void {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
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

export function renderScreen(client: FakeClient, assistantID = "a1") {
  return render(
    <KnowledgeBaseScreen
      api={createManagementAPI(client)}
      assistantID={assistantID}
      assistantName="Support"
      onEdit={() => undefined}
    />,
  );
}

export function requests(client: FakeClient, method: string): ManagementRequest[] {
  return client.requests.filter((request) => request.method === method);
}

export function choose(name: string, content: string, type = ""): void {
  fireEvent.change(screen.getByLabelText("File to upload"), {
    target: { files: [new File([content], name, { type })] },
  });
}

export function uploadButton(name = "Upload"): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

export async function chooseAndWait(name: string, content: string): Promise<void> {
  choose(name, content);
  await waitFor(() => expect(uploadButton().disabled).toBe(false));
}

export async function tick(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}
