import type {
  ManagementClient,
  ManagementRequest,
} from "@wisp-embed/sdk/managementClient";
import type {
  Assistant,
  AssistantDocument,
  Issue,
  Model,
} from "./assistantForm.js";

export type Outcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "invalid"; issues: Issue[] }
  | { kind: "refused"; status: number; error: string }
  | { kind: "unknown" };

export interface ManagementAPI {
  listAssistants: () => Promise<Outcome<Assistant[]>>;
  readAssistant: (assistantID: string) => Promise<Outcome<Assistant>>;
  listModels: () => Promise<Outcome<Model[]>>;
  createAssistant: (document: AssistantDocument) => Promise<Outcome<Assistant>>;
  replaceAssistant: (
    assistantID: string,
    document: AssistantDocument,
  ) => Promise<Outcome<Assistant>>;
}

const uncertainFailures = new Set([
  "requestRejected",
  "responseLost",
  "streamBroken",
]);

async function send<T>(
  client: Pick<ManagementClient, "request">,
  request: ManagementRequest,
  read: (body: unknown) => T,
): Promise<Outcome<T>> {
  let answer: Awaited<ReturnType<ManagementClient["request"]>>;
  try {
    answer = await client.request(request);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { kind: "unknown" };
    }
    return { kind: "refused", status: 0, error: "credentialUnavailable" };
  }
  if (!(answer instanceof Response)) {
    if (uncertainFailures.has(answer.failure)) {
      return { kind: "unknown" };
    }
    return { kind: "refused", status: 0, error: answer.failure };
  }
  let body: unknown;
  try {
    body = await answer.json();
  } catch {
    if (answer.ok) {
      return { kind: "unknown" };
    }
    return {
      kind: "refused",
      status: answer.status,
      error: "unreadableResponse",
    };
  }
  const shaped = body as { error?: string; issues?: Issue[] };
  if (
    answer.status === 400 &&
    shaped.error === "invalidRequest" &&
    Array.isArray(shaped.issues)
  ) {
    return { kind: "invalid", issues: shaped.issues };
  }
  if (!answer.ok) {
    return {
      kind: "refused",
      status: answer.status,
      error: shaped.error ?? "failed",
    };
  }
  return { kind: "ok", value: read(body) };
}

export function createManagementAPI(
  client: Pick<ManagementClient, "request">,
): ManagementAPI {
  return {
    listAssistants: () =>
      send(
        client,
        { method: "GET", path: "/v1/assistants" },
        (body) => (body as { assistants: Assistant[] }).assistants,
      ),
    readAssistant: (assistantID) =>
      send(
        client,
        {
          method: "GET",
          path: `/v1/assistants/${encodeURIComponent(assistantID)}`,
        },
        (body) => body as Assistant,
      ),
    listModels: () =>
      send(
        client,
        { method: "GET", path: "/v1/models" },
        (body) => (body as { models: Model[] }).models,
      ),
    createAssistant: (document) =>
      send(
        client,
        { method: "POST", path: "/v1/assistants", body: document },
        (body) => body as Assistant,
      ),
    replaceAssistant: (assistantID, document) =>
      send(
        client,
        {
          method: "PUT",
          path: `/v1/assistants/${encodeURIComponent(assistantID)}`,
          body: document,
        },
        (body) => body as Assistant,
      ),
  };
}
