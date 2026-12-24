import { act, cleanup, render } from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, beforeEach, vi } from "vitest";
import type { Route } from "../src/consoleRoutes.js";
import type { KnowledgeFile } from "../src/managementAPI.js";
import { OrganizationConsole } from "../src/organizationConsole.js";
import {
  assistant,
  document,
  fakeClient,
  json,
  knowledgeFile,
  models,
} from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

export type Handler = (request: ManagementRequest) => Answer | undefined;

export const stored = [
  assistant(),
  assistant({ assistantID: "a2", document: { ...document, name: "Sales" } }),
];

export function useWorkspaceTimers(): void {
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

export function service(
  files: Record<string, KnowledgeFile[]>,
  override: Handler = () => undefined,
): FakeClient {
  return fakeClient((request) => {
    const answer = override(request);
    if (answer) {
      return answer;
    }
    if (request.path === "/v1/models") {
      return json(200, { models });
    }
    if (request.path === "/v1/assistants") {
      return json(200, { assistants: stored });
    }
    if (request.path === "/v1/back-office-keys") {
      return json(200, { backOfficeKeys: [] });
    }
    const assistantID = request.path.split("/")[3] ?? "";
    if (request.method === "PUT") {
      return json(202, knowledgeFile({ state: "indexing" }));
    }
    if (request.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    return json(200, { revision: 1, files: files[assistantID] ?? [] });
  });
}

export function knowledgeReads(
  client: FakeClient,
  assistantID: string,
): number {
  return client.requests.filter(
    (request) =>
      request.method === "GET" &&
      request.path === `/v1/assistants/${assistantID}/knowledge-base`,
  ).length;
}

export function renderAt(client: FakeClient, route: Route) {
  const navigate = vi.fn<(route: Route) => void>();
  const view = render(
    <OrganizationConsole
      serviceURL="https://embed.example.com"
      createClient={() => client}
      route={route}
      navigate={navigate}
    />,
  );
  const go = (next: Route) =>
    view.rerender(
      <OrganizationConsole
        serviceURL="https://embed.example.com"
        createClient={() => client}
        route={next}
        navigate={navigate}
      />,
    );
  return { navigate, go };
}

export async function tick(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}
