import type {
  ManagementClient,
  ManagementRequest,
} from "@usewisp/embed-sdk/managementClient";
import type { ChannelFailure } from "@usewisp/embed-sdk/channelFailure";
import type {
  Assistant,
  AssistantDocument,
  Model,
} from "../src/assistantForm.js";
import type { APIKey, KnowledgeFile } from "../src/managementAPI.js";

export const models: Model[] = [
  {
    modelID: "fake-model",
    label: "Fake Model",
    default: true,
    outputTokens: 4096,
    price: {
      usdPerMillionInputTokens: 1,
      usdPerMillionCachedInputTokens: 0.5,
      usdPerMillionOutputTokens: 2,
    },
    regions: [
      { providerID: "a", region: "eu-west" },
      { providerID: "b", region: "us-east" },
      { providerID: "c", region: "eu-west" },
    ],
  },
  {
    modelID: "fake-other",
    label: "Fake Other",
    default: false,
    price: {
      usdPerMillionInputTokens: 3,
      usdPerMillionCachedInputTokens: 3,
      usdPerMillionOutputTokens: 9,
    },
    regions: [{ providerID: "a", region: "eu-west" }],
  },
];

export const document: AssistantDocument = {
  name: "Support",
  prompt: { template: "You help on the {{plan}} plan.", variables: ["plan"] },
  model: "fake-model",
  clientTools: [
    {
      name: "getBalance",
      description: "Reads the balance",
      parameters: {
        type: "object",
        properties: { currency: { type: "string" } },
      },
      timeoutSeconds: 30,
    },
  ],
  limits: {
    tokensPerEndUserPerDay: 1000,
    concurrentTurnsPerEndUser: 2,
    imageBytes: 1024,
    imagesPerMessage: 3,
    documentBytes: 2048,
    documentsPerMessage: 2,
  },
  retentionMinutes: 60,
  allowedOrigins: ["https://app.example.com"],
  dictation: true,
};

export function assistant(overrides: Partial<Assistant> = {}): Assistant {
  return {
    assistantID: "a1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    document,
    modelWithdrawal: null,
    ...overrides,
  };
}

export function knowledgeFile(
  overrides: Partial<KnowledgeFile> = {},
): KnowledgeFile {
  return {
    fileID: "f1",
    name: "guide.md",
    mediaType: "text/markdown",
    bytes: 2048,
    state: "indexed",
    passageCount: 3,
    createdAt: "2026-01-03T00:00:00.000Z",
    updatedAt: "2026-01-03T00:00:00.000Z",
    ...overrides,
  };
}

export function apiKey(overrides: Partial<APIKey> = {}): APIKey {
  return {
    keyID: "k1",
    name: "Backend",
    assistantIDs: null,
    createdByMember: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    lastUsedAt: null,
    state: "active",
    pendingUntil: null,
    ...overrides,
  };
}

export function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export type Answer =
  Response | ChannelFailure | Promise<Response | ChannelFailure>;

export interface FakeClient extends ManagementClient {
  requests: ManagementRequest[];
  closed: () => boolean;
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function fakeClient(
  answer: (request: ManagementRequest) => Answer,
): FakeClient {
  let closed = false;
  const requests: ManagementRequest[] = [];
  return {
    requests,
    closed: () => closed,
    request: async (request) => {
      requests.push(request);
      return answer(request);
    },
    get status() {
      return "idle" as ManagementClient["status"];
    },
    close: () => {
      closed = true;
    },
  };
}
