import { browserKeyHeader, browserSessionTokenPath, generateBrowserKey, signProof } from "@usewisp/embed-protocol/browserKey";
import type { ProofPurpose } from "@usewisp/embed-protocol/browserKey";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { capabilitiesPath } from "@usewisp/embed-protocol/capabilities";
import { contextualUpdatesPath } from "@usewisp/embed-protocol/contextualUpdate";
import { conversationPath, conversationsPath } from "@usewisp/embed-protocol/conversation";
import { dictationPath } from "@usewisp/embed-protocol/dictation";
import { documentPath } from "@usewisp/embed-protocol/document";
import { imagePath } from "@usewisp/embed-protocol/image";
import { turnCancelPath, turnPath } from "@usewisp/embed-protocol/turn";
import { chunkBytes, realtimeChunkPath, realtimeDictationPath, realtimeEventsPath, realtimeStopPath } from "@usewisp/embed-protocol/realtimeDictation";
import { sessionTokenPath } from "@usewisp/embed-protocol/sessionToken";
import { createMemoryKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import { RequestFailed } from "@usewisp/embed-sdk/transport";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceConfig } from "../../src/config.js";
import { defaultBrowserTokenIssuance } from "../../src/issuanceGate.js";
import { defaultStartRates } from "../../src/realtimeStartLimits.js";
import { call, createTestAssistant, createTestOrganization, newClerkOrganizationID, publicDocument, testDocument } from "../helpers/api.js";
import type { TestAssistant } from "../helpers/api.js";
import { exchange, openChannel } from "../helpers/fakeEnclave.js";
import { invoicePNG } from "../helpers/images.js";
import type { TestChannel } from "../helpers/fakeEnclave.js";
import { mintSessionToken } from "../helpers/sealed.js";
import { databaseURL, modelRequests, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const allowed = "https://app.example.com";

async function setPublicAccess(on: boolean): Promise<void> {
  const { access, ...document } = publicDocument({ publicAccess: on });
  expect(access).toBe("noBackend");
  expect((await call(stack.service.url, "PUT", `/v1/assistants/${assistant.assistantID}`, { key: stack.key, body: document })).status).toBe(200);
}
let stack: Stack;
let assistant: TestAssistant;
let counter = 0;

async function start(overrides: Partial<ServiceConfig> = {}): Promise<void> {
  stack = await startStack(overrides);
  stack.fake.set({ deltas: ["Hello from the site"] });
  assistant = await createTestAssistant(stack.service.url, stack.key, publicDocument());
  stack.innerRequests.length = 0;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await stack.close();
});

interface Sealed {
  status: number;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

async function sealed(channel: TestChannel, method: string, path: string, headers: Record<string, string>, body?: string | Uint8Array, origin?: string): Promise<Sealed> {
  counter += 1;
  let bytes: Uint8Array | undefined;
  if (typeof body === "string") {
    bytes = new TextEncoder().encode(body);
  } else {
    bytes = body;
  }
  const reply = await exchange(channel, counter, { method, path, headers }, bytes, { origin });
  let parsed: Record<string, unknown> = {};
  if (reply.text !== "") {
    parsed = JSON.parse(reply.text) as Record<string, unknown>;
  }
  return { status: reply.head.status, headers: reply.head.headers, body: parsed };
}

interface ProofOptions {
  purpose?: ProofPurpose;
  channel?: TestChannel;
  assistantID?: string;
}

async function proof(pair: CryptoKeyPair, channel: TestChannel, assistantID: string, options: ProofOptions = {}): Promise<string> {
  return signProof(pair, options.purpose ?? "sessionToken", fromB64u((options.channel ?? channel).channelID) ?? new Uint8Array(0), options.assistantID ?? assistantID);
}

async function mint(channel: TestChannel, pair: CryptoKeyPair, assistantID: string, options: ProofOptions & { body?: string; origin?: string } = {}): Promise<Sealed> {
  const headers = { "content-type": "application/json", [browserKeyHeader]: await proof(pair, channel, assistantID, options) };
  return sealed(channel, "POST", browserSessionTokenPath(assistantID), headers, options.body ?? "{}", options.origin);
}

async function listConversations(channel: TestChannel, token: string, header: string | undefined): Promise<Sealed> {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (header !== undefined) {
    headers[browserKeyHeader] = header;
  }
  return sealed(channel, "GET", conversationsPath(assistant.assistantID), headers);
}

function handshakes(requests: string[]): number {
  return requests.filter((url) => url.endsWith("/v1/handshake")).length;
}

function recordingFetch(urls: string[]): typeof fetch {
  return (input, init) => {
    urls.push(String(input));
    return fetch(input, init);
  };
}

describe("an SDK client with only the service URL and the Assistant ID", () => {
  beforeEach(() => start());

  it("gets an answer through one handshake, with uploads and dictation closed", async () => {
    const urls: string[] = [];
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", fetch: recordingFetch(urls) });
    try {
      const conversation = client.startConversation();
      expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "Hello from the site" });
      expect(handshakes(urls)).toBe(1);
      expect(stack.innerRequests.map((request) => request.path)).toEqual([browserSessionTokenPath(assistant.assistantID), expect.stringContaining("/turns")]);
      const capabilities = await client.capabilities();
      expect([capabilities.images.maxImagesPerMessage, capabilities.documents?.maxDocumentsPerMessage, capabilities.dictation]).toEqual([0, 0, false]);
      expect((await client.listConversations()).conversations.map((listed) => listed.conversationID)).toEqual([conversation.conversationID]);
    } finally {
      client.close();
    }
  });

  it("renews its token and proves its key again on the next channel, as the same End User", async () => {
    const urls: string[] = [];
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", fetch: recordingFetch(urls) });
    try {
      const first = client.startConversation();
      await first.sendMessage("Hi");
      const later = Date.now() + 16 * 60 * 1000;
      vi.spyOn(Date, "now").mockReturnValue(later);
      expect(await client.startConversation().sendMessage("Again")).toEqual({ status: "completed", text: "Hello from the site" });
      expect(handshakes(urls)).toBe(2);
      expect(stack.innerRequests.filter((request) => request.path === browserSessionTokenPath(assistant.assistantID))).toHaveLength(2);
      expect((await client.listConversations()).conversations.map((listed) => listed.conversationID)).toContain(first.conversationID);
    } finally {
      client.close();
    }
  });

  it("shares one Browser Key between the clients of a page, so a second client finds the first one's Conversations", async () => {
    const one = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off" });
    const two = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off" });
    try {
      const [started] = await Promise.all([one.startConversation(), two.capabilities()]);
      await started.sendMessage("Hi");
      expect((await two.listConversations()).conversations.map((listed) => listed.conversationID)).toEqual([started.conversationID]);
    } finally {
      one.close();
      two.close();
    }
  });

  it("is refused with a clear code by an Assistant that needs getSessionToken", async () => {
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: stack.assistant.assistantID, verification: "off" });
    try {
      expect(await client.startConversation().sendMessage("Hi")).toMatchObject({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 409, code: "sessionTokenRequired" });
      await expect(client.capabilities()).rejects.toMatchObject({ reason: "refused", httpStatus: 409, code: "sessionTokenRequired" });
    } finally {
      client.close();
    }
  });
});

describe("a channel that answers unknown_channel", () => {
  beforeEach(() => start());

  it("is replaced, and the Turn is read back and sent again with a proof for the new channel", async () => {
    const urls: string[] = [];
    let dropNext = false;
    const dropping: typeof fetch = (input, init) => {
      urls.push(String(input));
      if (dropNext && String(input).includes("/v1/c/")) {
        dropNext = false;
        return Promise.resolve(new Response(JSON.stringify({ error: "unknown_channel" }), { status: 404, headers: { "content-type": "application/json" } }));
      }
      return fetch(input, init);
    };
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", fetch: dropping });
    try {
      const conversation = client.startConversation();
      await conversation.sendMessage("Hi");
      dropNext = true;
      expect(await conversation.sendMessage("Again")).toEqual({ status: "completed", text: "Hello from the site" });
      expect(handshakes(urls)).toBe(2);
      expect((await conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage", "endUserMessage", "assistantMessage"]);
    } finally {
      client.close();
    }
  });
});

describe("the public Session Token route", () => {
  beforeEach(() => start());

  it("issues a token for a key proven for this channel, this Assistant and minting, and for nothing else", async () => {
    const pair = await generateBrowserKey();
    const channel = await openChannel(stack.service.url);
    const other = await openChannel(stack.service.url);
    const second = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "second" }));
    const unauthenticated = { status: 401, body: { error: "unauthenticated" } };
    expect(await mint(channel, pair, assistant.assistantID, { channel: other })).toMatchObject(unauthenticated);
    expect(await mint(channel, pair, assistant.assistantID, { assistantID: second.assistantID })).toMatchObject(unauthenticated);
    expect(await mint(channel, pair, assistant.assistantID, { purpose: "request" })).toMatchObject(unauthenticated);
    expect(await sealed(channel, "POST", browserSessionTokenPath(assistant.assistantID), { "content-type": "application/json" }, "{}")).toMatchObject(unauthenticated);
    expect(await mint(channel, pair, "not-a-uuid")).toMatchObject({ status: 404, body: { error: "assistantNotFound" } });
    expect(await mint(channel, pair, assistant.assistantID)).toMatchObject({ status: 201, body: { token: expect.stringMatching(/^wst_/), expiresIn: 900 } });
  });

  it("takes no identity, Prompt Variable or usage group from the caller", async () => {
    const pair = await generateBrowserKey();
    const channel = await openChannel(stack.service.url);
    for (const body of [{ endUserID: "chosen" }, { promptVariables: { plan: "pro" } }, { usageGroupID: "group" }]) {
      expect(await mint(channel, pair, assistant.assistantID, { body: JSON.stringify(body) })).toMatchObject({ status: 400, body: { error: "invalidRequest" } });
    }
  });

  it("refuses an Assistant with a backend, a switched-off Assistant, a foreign origin and an Organization pending approval", async () => {
    const pair = await generateBrowserKey();
    const channel = await openChannel(stack.service.url);
    expect(await mint(channel, pair, stack.assistant.assistantID)).toMatchObject({ status: 409, body: { error: "sessionTokenRequired" } });
    expect(await mint(channel, pair, assistant.assistantID, { origin: "https://evil.example" })).toMatchObject({ status: 403, body: { error: "originNotAllowed" } });
    expect(await mint(channel, pair, assistant.assistantID, { origin: allowed })).toMatchObject({ status: 201 });
    const off = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "off", publicAccess: false }));
    expect(await mint(channel, pair, off.assistantID)).toMatchObject({ status: 403, body: { error: "publicAccessOff" } });
    const database = new pg.Pool({ connectionString: databaseURL });
    try {
      await database.query("UPDATE organizations SET approved_at = NULL WHERE organization_id = $1", [stack.organization.organizationID]);
      expect(await mint(channel, pair, assistant.assistantID)).toMatchObject({ status: 403, body: { error: "organizationPendingApproval" } });
    } finally {
      await database.query("UPDATE organizations SET approved_at = now() WHERE organization_id = $1", [stack.organization.organizationID]);
      await database.end();
    }
  });

  it("is refused to the Organization's backend for this Assistant", async () => {
    const minted = await call(stack.service.url, "POST", sessionTokenPath(assistant.assistantID), { key: stack.key, body: { endUserID: "chosen" } });
    expect(minted).toMatchObject({ status: 409, body: { error: "noBackendAssistant" } });
  });
});

describe("the issuance of public Session Tokens", () => {
  beforeEach(() => start({ browserTokenIssuance: { ...defaultBrowserTokenIssuance, perAssistant: { perSecond: 0.01, burst: 2 } } }));

  it("is throttled per Assistant across keys, renewals included, with a retry time the SDK reports", async () => {
    const channel = await openChannel(stack.service.url);
    const pair = await generateBrowserKey();
    expect((await mint(channel, pair, assistant.assistantID)).status).toBe(201);
    expect((await mint(channel, await generateBrowserKey(), assistant.assistantID)).status).toBe(201);
    const refused = await mint(channel, pair, assistant.assistantID);
    expect([refused.status, refused.body, Number(refused.headers["retry-after"])]).toEqual([429, { error: "sessionTokensBusy" }, expect.any(Number)]);
    const other = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "other" }));
    expect((await mint(channel, pair, other.assistantID)).status).toBe(201);
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off" });
    try {
      const failed = await client.capabilities().catch((error: unknown) => error);
      expect(failed).toBeInstanceOf(RequestFailed);
      expect(failed).toMatchObject({ reason: "refused", httpStatus: 429, code: "sessionTokensBusy", retryAt: expect.any(String) });
    } finally {
      client.close();
    }
  });
});

describe("a mint the Assistant's bucket refuses", () => {
  beforeEach(() => start({ browserTokenIssuance: { perChannel: { perSecond: 0.001, burst: 2 }, global: { perSecond: 0.001, burst: 2 }, perAssistant: { perSecond: 0.001, burst: 1 } } }));

  it("spends neither its channel's token nor the route's", async () => {
    const channel = await openChannel(stack.service.url);
    const pair = await generateBrowserKey();
    expect((await mint(channel, pair, assistant.assistantID)).status).toBe(201);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await mint(channel, pair, assistant.assistantID)).toMatchObject({ status: 429, body: { error: "sessionTokensBusy" } });
    }
    const other = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "other" }));
    expect((await mint(channel, pair, other.assistantID)).status).toBe(201);
  });
});

describe("a mint for an Assistant with a backend", () => {
  beforeEach(() => start({ browserTokenIssuance: { perChannel: { perSecond: 0.001, burst: 2 }, global: { perSecond: 0.001, burst: 2 }, perAssistant: { perSecond: 0.001, burst: 2 } } }));

  it("keeps answering sessionTokenRequired, before the buckets and the proof, once the Assistant is known", async () => {
    const channel = await openChannel(stack.service.url);
    const other = await openChannel(stack.service.url);
    const pair = await generateBrowserKey();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect(await mint(channel, pair, stack.assistant.assistantID)).toMatchObject({ status: 409, body: { error: "sessionTokenRequired" } });
    }
    expect(await mint(channel, pair, stack.assistant.assistantID, { channel: other })).toMatchObject({ status: 409, body: { error: "sessionTokenRequired" } });
    expect((await mint(channel, pair, assistant.assistantID)).status).toBe(201);
  });
});

describe("a mint refused for good", () => {
  beforeEach(() => start({ browserTokenIssuance: { perChannel: { perSecond: 0.001, burst: 2 }, global: { perSecond: 0.001, burst: 2 }, perAssistant: { perSecond: 0.001, burst: 2 } } }));

  async function refusedEachTime(assistantID: string, refusal: { status: number; error: string }, origin?: string): Promise<void> {
    const channel = await openChannel(stack.service.url);
    const pair = await generateBrowserKey();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect(await mint(channel, pair, assistantID, { origin })).toMatchObject({ status: refusal.status, body: { error: refusal.error } });
    }
  }

  it("keeps answering assistantNotFound for an unknown Assistant, before the buckets", async () => {
    await refusedEachTime(crypto.randomUUID(), { status: 404, error: "assistantNotFound" });
  });

  it("keeps answering publicAccessOff, before the buckets", async () => {
    const off = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "off", publicAccess: false }));
    await refusedEachTime(off.assistantID, { status: 403, error: "publicAccessOff" });
  });

  it("does not keep organizationPendingApproval, so a mint right after the approval succeeds", async () => {
    const database = new pg.Pool({ connectionString: databaseURL });
    const channel = await openChannel(stack.service.url);
    const pair = await generateBrowserKey();
    try {
      await database.query("UPDATE organizations SET approved_at = NULL WHERE organization_id = $1", [stack.organization.organizationID]);
      expect(await mint(channel, pair, assistant.assistantID)).toMatchObject({ status: 403, body: { error: "organizationPendingApproval" } });
      await database.query("UPDATE organizations SET approved_at = now() WHERE organization_id = $1", [stack.organization.organizationID]);
      expect((await mint(channel, pair, assistant.assistantID)).status).toBe(201);
    } finally {
      await database.query("UPDATE organizations SET approved_at = now() WHERE organization_id = $1", [stack.organization.organizationID]);
      await database.end();
    }
  });

  it("keeps answering originNotAllowed to that origin only, so an allowed origin still mints", async () => {
    await refusedEachTime(assistant.assistantID, { status: 403, error: "originNotAllowed" }, "https://evil.example");
    expect((await mint(await openChannel(stack.service.url), await generateBrowserKey(), assistant.assistantID, { origin: allowed })).status).toBe(201);
  });

  it("answers from the stored Assistant again as soon as it is replaced", async () => {
    const origin = "https://other.example";
    await refusedEachTime(assistant.assistantID, { status: 403, error: "originNotAllowed" }, origin);
    const { access, ...document } = publicDocument({ allowedOrigins: [allowed, origin] });
    expect(access).toBe("noBackend");
    expect((await call(stack.service.url, "PUT", `/v1/assistants/${assistant.assistantID}`, { key: stack.key, body: document })).status).toBe(200);
    expect((await mint(await openChannel(stack.service.url), await generateBrowserKey(), assistant.assistantID, { origin })).status).toBe(201);
  });
});

describe("a request with a public Session Token", () => {
  beforeEach(() => start());

  it("needs a proof of the token's own key for the channel it comes on and for this Assistant", async () => {
    const pair = await generateBrowserKey();
    const channel = await openChannel(stack.service.url);
    const token = String((await mint(channel, pair, assistant.assistantID)).body.token);
    const unauthenticated = { status: 401, body: { error: "unauthenticated" } };
    expect(await listConversations(channel, token, await proof(pair, channel, assistant.assistantID, { purpose: "request" }))).toMatchObject({ status: 200 });
    expect(await listConversations(channel, token, undefined)).toMatchObject(unauthenticated);
    expect(await listConversations(channel, token, await proof(pair, channel, assistant.assistantID))).toMatchObject(unauthenticated);
    const other = await openChannel(stack.service.url);
    expect(await listConversations(channel, token, await proof(pair, other, assistant.assistantID, { purpose: "request" }))).toMatchObject(unauthenticated);
    expect(await listConversations(other, token, await proof(pair, channel, assistant.assistantID, { purpose: "request" }))).toMatchObject(unauthenticated);
    const second = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "second" }));
    expect(await listConversations(channel, token, await proof(pair, channel, second.assistantID, { purpose: "request" }))).toMatchObject(unauthenticated);
    const thief = await generateBrowserKey();
    expect(await listConversations(other, token, await proof(thief, other, assistant.assistantID, { purpose: "request" }))).toMatchObject(unauthenticated);
  });

  it("is checked for its proof before the Assistant is read, so a copied token learns nothing of a deleted Assistant", async () => {
    const pair = await generateBrowserKey();
    const channel = await openChannel(stack.service.url);
    const token = String((await mint(channel, pair, assistant.assistantID)).body.token);
    expect((await call(stack.service.url, "DELETE", `/v1/assistants/${assistant.assistantID}`, { key: stack.key })).status).toBe(204);
    expect(await listConversations(channel, token, undefined)).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    expect(await listConversations(channel, token, await proof(pair, channel, assistant.assistantID, { purpose: "request" }))).toMatchObject({ status: 404, body: { error: "assistantNotFound" } });
  });

  it("refuses new paid work once public access is suspended, admits reads, cleanup and capabilities, and works again once restored", async () => {
    const pair = await generateBrowserKey();
    const store = createMemoryKeyStore();
    await store.keepFirst(`${new URL(stack.service.url).origin} ${assistant.assistantID}`, pair);
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", browserKeyStore: store });
    const conversation = client.startConversation();
    await conversation.sendMessage("Hi");
    client.close();
    const channel = await openChannel(stack.service.url);
    const token = String((await mint(channel, pair, assistant.assistantID)).body.token);
    const headers = { authorization: `Bearer ${token}`, [browserKeyHeader]: await proof(pair, channel, assistant.assistantID, { purpose: "request" }), "content-type": "application/json" };
    const assistantID = assistant.assistantID;
    const conversationID = conversation.conversationID;
    const unknown = randomUUID();
    await setPublicAccess(false);
    const statuses = {
      mint: (await mint(channel, pair, assistantID)).status,
      turn: (await sealed(channel, "POST", turnPath(assistantID, conversationID), headers, JSON.stringify({ messageID: randomUUID(), message: "Again" }))).status,
      contextualUpdates: (await sealed(channel, "POST", contextualUpdatesPath(assistantID, conversationID), headers, JSON.stringify({ updates: ["Opened the plans"] }))).status,
      documentUpload: (await sealed(channel, "PUT", documentPath(assistantID, conversationID, unknown), headers, "{}")).status,
      dictation: (await sealed(channel, "POST", dictationPath(assistantID), headers, "{}")).status,
      realtimeStart: (await sealed(channel, "PUT", realtimeDictationPath(assistantID, unknown), headers, "{}")).status,
      list: (await listConversations(channel, token, headers[browserKeyHeader])).status,
      read: (await sealed(channel, "GET", conversationPath(assistantID, conversationID), headers)).status,
      capabilities: (await sealed(channel, "GET", capabilitiesPath(assistantID), headers)).status,
      cancel: (await sealed(channel, "POST", turnCancelPath(assistantID, conversationID), headers, "{}")).status,
      image: (await sealed(channel, "GET", imagePath(assistantID, conversationID, 1, 0), headers)).status,
      documentDelete: (await sealed(channel, "DELETE", documentPath(assistantID, conversationID, unknown), headers)).status,
      realtimeDelete: (await sealed(channel, "DELETE", realtimeDictationPath(assistantID, unknown), headers)).status,
    };
    expect(statuses).toEqual({ mint: 403, turn: 403, contextualUpdates: 403, documentUpload: 403, dictation: 403, realtimeStart: 403, list: 200, read: 200, capabilities: 200, cancel: 400, image: 404, documentDelete: 404, realtimeDelete: 204 });
    expect((await sealed(channel, "POST", turnPath(assistantID, conversationID), headers, "{}")).body).toEqual({ error: "publicAccessOff" });
    expect(await listConversations(channel, token, undefined)).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    const database = new pg.Pool({ connectionString: databaseURL, max: 1 });
    await database.query("UPDATE organizations SET approved_at = NULL WHERE organization_id = $1", [stack.organization.organizationID]);
    try {
      expect(await listConversations(channel, token, headers[browserKeyHeader])).toMatchObject({ status: 403, body: { error: "organizationPendingApproval" } });
    } finally {
      await database.query("UPDATE organizations SET approved_at = now() WHERE organization_id = $1", [stack.organization.organizationID]);
      await database.end();
    }
    expect((await sealed(channel, "DELETE", conversationPath(assistantID, conversationID), headers)).status).toBe(204);
    await setPublicAccess(true);
    expect((await mint(channel, pair, assistantID)).status).toBe(201);
    expect((await sealed(channel, "GET", conversationsPath(assistantID), headers)).status).toBe(200);
  });

  it("lets a running Turn be stopped after suspension, keeps the history, and keeps the switch off through a replacement that omits it", async () => {
    let release: (value: undefined) => void = () => undefined;
    stack.fake.set({ responder: () => new Promise<undefined>((resolve) => {
      release = resolve;
    }) });
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", browserKeyStore: createMemoryKeyStore() });
    try {
      const conversation = client.startConversation();
      const sent = conversation.sendMessage("Hi");
      await waitFor(() => modelRequests(stack.fake).length === 1);
      await setPublicAccess(false);
      const { publicAccess, ...omitted } = publicDocument({ publicAccess: false });
      expect(publicAccess).toBe(false);
      expect((await call(stack.service.url, "PUT", `/v1/assistants/${assistant.assistantID}`, { key: stack.key, body: { ...omitted, name: "Renamed" } })).status).toBe(200);
      expect((await call<{ document: Record<string, unknown> }>(stack.service.url, "GET", `/v1/assistants/${assistant.assistantID}`, { key: stack.key })).body.document).toMatchObject({ name: "Renamed", publicAccess: false });
      expect(await conversation.stop()).toBe("cancelled");
      release(undefined);
      expect(await sent).toMatchObject({ status: "failed", reason: "cancelled", endedBy: "endUser" });
      expect((await client.listConversations()).conversations.map((listed) => listed.conversationID)).toEqual([conversation.conversationID]);
      expect(await conversation.sendMessage("Again")).toMatchObject({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 403, code: "publicAccessOff" });
    } finally {
      client.close();
    }
  });

  it("switches public access alone through its route, idempotent, only on an Assistant without a backend", async () => {
    const path = `/v1/assistants/${assistant.assistantID}/public-access`;
    const off = await call<{ updatedAt: string; document: Record<string, unknown> }>(stack.service.url, "PUT", path, { key: stack.key, body: { publicAccess: false } });
    expect([off.status, off.body.document.publicAccess, off.body.document.name]).toEqual([200, false, assistant.document.name]);
    const again = await call<{ updatedAt: string }>(stack.service.url, "PUT", path, { key: stack.key, body: { publicAccess: false } });
    expect([again.status, again.body.updatedAt]).toEqual([200, off.body.updatedAt]);
    const withBackend = await createTestAssistant(stack.service.url, stack.key, testDocument());
    const refusals = [
      await call(stack.service.url, "PUT", `/v1/assistants/${withBackend.assistantID}/public-access`, { key: stack.key, body: { publicAccess: true } }),
      await call(stack.service.url, "PUT", path, { key: stack.key, body: { publicAccess: true, name: "Other" } }),
      await call(stack.service.url, "PUT", `/v1/assistants/${randomUUID()}/public-access`, { key: stack.key, body: { publicAccess: true } }),
      await call(stack.service.url, "PUT", "/v1/assistants/nope/public-access", { key: stack.key, body: { publicAccess: true } }),
      await call(stack.service.url, "PUT", path, { body: { publicAccess: true } }),
    ];
    expect(refusals.map((response) => response.status)).toEqual([400, 400, 404, 404, 401]);
    expect(refusals[0]?.body).toEqual({ error: "invalidRequest", issues: [{ path: "publicAccess", message: "publicAccess is set only on an Assistant without a backend" }] });
    const stale = await call(stack.service.url, "PUT", `${path}?ifUpdatedAt=${encodeURIComponent(assistant.updatedAt)}`, { key: stack.key, body: { publicAccess: true } });
    const malformed = await call(stack.service.url, "PUT", `${path}?ifUpdatedAt=yesterday`, { key: stack.key, body: { publicAccess: true } });
    expect([stale.status, stale.body, malformed.status]).toEqual([409, { error: "assistantChanged" }, 400]);
    const reviewed = await call<{ document: Record<string, unknown> }>(stack.service.url, "PUT", `${path}?ifUpdatedAt=${encodeURIComponent(off.body.updatedAt)}`, { key: stack.key, body: { publicAccess: true } });
    expect([reviewed.status, reviewed.body.document.publicAccess]).toEqual([200, true]);
    const staleNoOp = await call(stack.service.url, "PUT", `${path}?ifUpdatedAt=${encodeURIComponent(off.body.updatedAt)}`, { key: stack.key, body: { publicAccess: true } });
    expect([staleNoOp.status, staleNoOp.body]).toEqual([409, { error: "assistantChanged" }]);
    expect((await mint(await openChannel(stack.service.url), await generateBrowserKey(), assistant.assistantID)).status).toBe(201);
  });

  it("admits no request of a suspended Assistant once the earlier token expires, since no new token is minted", async () => {
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", browserKeyStore: createMemoryKeyStore() });
    try {
      await client.startConversation().sendMessage("Hi");
      await setPublicAccess(false);
      expect((await client.listConversations()).conversations).toHaveLength(1);
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
      await expect(client.listConversations()).rejects.toMatchObject({ httpStatus: 403, code: "publicAccessOff" });
    } finally {
      client.close();
    }
  });

  it("stops being honoured once the Organization is not approved, while a Turn already admitted runs on and a backend's token still works", async () => {
    const pair = await generateBrowserKey();
    const channel = await openChannel(stack.service.url);
    const token = String((await mint(channel, pair, assistant.assistantID)).body.token);
    const header = await proof(pair, channel, assistant.assistantID, { purpose: "request" });
    const backendToken = (await call<{ token: string }>(stack.service.url, "POST", sessionTokenPath(stack.assistant.assistantID), { key: stack.key, body: { endUserID: "member" } })).body.token;
    let release: (value: undefined) => void = () => undefined;
    const held = new Promise<undefined>((resolve) => {
      release = resolve;
    });
    stack.fake.set({ responder: () => held });
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off" });
    const database = new pg.Pool({ connectionString: databaseURL });
    try {
      const running = client.startConversation().sendMessage("Hi");
      await waitFor(() => modelRequests(stack.fake).length === 1);
      await database.query("UPDATE organizations SET approved_at = NULL WHERE organization_id = $1", [stack.organization.organizationID]);
      expect(await listConversations(channel, token, header)).toMatchObject({ status: 403, body: { error: "organizationPendingApproval" } });
      expect(await sealed(channel, "GET", conversationsPath(stack.assistant.assistantID), { authorization: `Bearer ${backendToken}` })).toMatchObject({ status: 200 });
      release(undefined);
      expect(await running).toEqual({ status: "completed", text: "Hello from the site" });
    } finally {
      release(undefined);
      client.close();
      await database.query("UPDATE organizations SET approved_at = now() WHERE organization_id = $1", [stack.organization.organizationID]);
      await database.end();
    }
  });

  it("needs the proof of its key on the realtime dictation routes, which run without the database", async () => {
    const pair = await generateBrowserKey();
    const other = await generateBrowserKey();
    const channel = await openChannel(stack.service.url);
    const token = String((await mint(channel, pair, assistant.assistantID)).body.token);
    const chunk = realtimeChunkPath(assistant.assistantID, crypto.randomUUID(), crypto.randomUUID(), 0);
    const send = async (headers: Record<string, string>) => sealed(channel, "PUT", chunk, { authorization: `Bearer ${token}`, ...headers }, "");
    const proven = await proof(pair, channel, assistant.assistantID, { purpose: "request" });
    expect(await send({})).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    expect(await send({ [browserKeyHeader]: await proof(other, channel, assistant.assistantID, { purpose: "request" }) })).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    expect(await send({ [browserKeyHeader]: proven })).toMatchObject({ status: 404, body: { error: "dictationNotFound" } });
    expect(await send({ [browserKeyHeader]: proven })).toMatchObject({ status: 404, body: { error: "dictationNotFound" } });
    const elsewhere = await openChannel(stack.service.url);
    expect(await sealed(elsewhere, "PUT", chunk, { authorization: `Bearer ${token}`, [browserKeyHeader]: proven }, "")).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
  });

  it("needs the proof of its key to stop a live realtime dictation and to read its events", { timeout: 60_000 }, async () => {
    const limits = { ...(publicDocument().limits as object), dictationSecondsPerDay: 600 };
    const { assistantID } = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "live", dictation: true, realtimeDictation: true, limits }));
    const pair = await generateBrowserKey();
    const other = await generateBrowserKey();
    const channel = await openChannel(stack.service.url);
    const token = String((await mint(channel, pair, assistantID)).body.token);
    const proven = { authorization: `Bearer ${token}`, [browserKeyHeader]: await proof(pair, channel, assistantID, { purpose: "request" }) };
    const unproven: Record<string, string>[] = [{ authorization: `Bearer ${token}` }, { authorization: `Bearer ${token}`, [browserKeyHeader]: await proof(other, channel, assistantID, { purpose: "request" }) }];
    const dictationID = randomUUID();
    const started = await sealed(channel, "PUT", realtimeDictationPath(assistantID, dictationID), { ...proven, "content-type": "application/json" }, JSON.stringify({ language: "fr", roomBytes: 16_384 }));
    const acceptanceID = String(started.body.acceptanceID);
    expect((await sealed(channel, "PUT", realtimeChunkPath(assistantID, dictationID, acceptanceID, 0), { ...proven, "content-type": "application/octet-stream" }, new Uint8Array(chunkBytes))).status).toBe(204);
    for (const headers of unproven) {
      expect(await sealed(channel, "GET", realtimeEventsPath(assistantID, dictationID, acceptanceID, 0), headers)).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
      expect(await sealed(channel, "PUT", realtimeStopPath(assistantID, dictationID, acceptanceID), { ...headers, "content-type": "application/json" }, JSON.stringify({ lastIndex: 0 }))).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    }
    expect((await sealed(channel, "PUT", realtimeStopPath(assistantID, dictationID, acceptanceID), { ...proven, "content-type": "application/json" }, JSON.stringify({ lastIndex: 0 }))).status).toBe(204);
    counter += 1;
    const events = await exchange(channel, counter, { method: "GET", path: realtimeEventsPath(assistantID, dictationID, acceptanceID, 0), headers: proven });
    expect([events.head.status, events.text]).toEqual([200, expect.stringContaining('"type":"final"')]);
  });

  it("is admitted without a usage group when the Organization requires one", async () => {
    expect((await call(stack.service.url, "PUT", "/v1/usage-groups/policy", { key: stack.key, body: { defaultMonthlyTokenLimit: null, required: true } })).status).toBe(200);
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off" });
    try {
      expect(await client.startConversation().sendMessage("Hi")).toEqual({ status: "completed", text: "Hello from the site" });
    } finally {
      client.close();
    }
  });
});

describe("the attachments of a public Assistant", () => {
  beforeEach(() => start());

  it("are bound to the Browser Key that sent them, so another key cannot attach, delete or read them", async () => {
    const caps = { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 50_000_000, tokensPerMonth: 500_000_000, concurrentTurns: 20 };
    const limits = { ...caps, imagesPerMessage: 2, documentsPerMessage: 2, attachmentBytesPerDay: 1_000_000, concurrentDocumentReads: 2 };
    const { assistantID } = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "attachments", limits }));
    const owner = createAssistantClient({ serviceURL: stack.service.url, assistantID, verification: "off", browserKeyStore: createMemoryKeyStore() });
    try {
      const conversation = owner.startConversation();
      expect(await conversation.sendMessage("Look", { images: [new Blob([Uint8Array.from(invoicePNG)], { type: "image/png" })] })).toMatchObject({ status: "completed" });
      const notes = await conversation.prepareDocument(new Blob(["Private notes"]), "notes.txt");
      const { conversationID } = conversation;
      const pair = await generateBrowserKey();
      const channel = await openChannel(stack.service.url);
      const token = String((await mint(channel, pair, assistantID)).body.token);
      const as = async (method: string, path: string, body?: string) => {
        const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", [browserKeyHeader]: await proof(pair, channel, assistantID, { purpose: "request" }) };
        return sealed(channel, method, path, headers, body);
      };
      const turn = JSON.stringify({ messageID: randomUUID(), message: { text: "Read it", documents: [notes.documentID] }, createsConversation: true });
      expect(await as("POST", turnPath(assistantID, conversationID), turn)).toMatchObject({ status: 404, body: { error: "documentNotFound" } });
      expect(await as("DELETE", documentPath(assistantID, conversationID, notes.documentID))).toMatchObject({ status: 404, body: { error: "documentNotFound" } });
      expect((await as("GET", conversationPath(assistantID, conversationID))).status).toBe(404);
      expect((await as("GET", imagePath(assistantID, conversationID, 1, 0))).status).toBe(404);
      expect(await conversation.sendMessage("Read it", { documents: [notes] })).toMatchObject({ status: "completed" });
      expect((await conversation.read()).entries.at(-2)).toMatchObject({ kind: "endUserMessage", documents: [{ documentID: notes.documentID, name: "notes.txt" }] });
    } finally {
      owner.close();
    }
  });

  it("advertise no file larger than the daily budget, and refuse one before reserving it", async () => {
    const caps = { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 50_000_000, tokensPerMonth: 500_000_000, concurrentTurns: 20 };
    const limits = { ...caps, imagesPerMessage: 2, documentsPerMessage: 2, attachmentBytesPerDay: 100, concurrentDocumentReads: 2 };
    const { assistantID } = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "attachments", limits }));
    const owner = createAssistantClient({ serviceURL: stack.service.url, assistantID, verification: "off", browserKeyStore: createMemoryKeyStore() });
    try {
      expect(await owner.capabilities()).toMatchObject({ maxAttachmentBytesPerDay: 100, images: { maxImageBytes: 100 }, documents: { maxDocumentBytes: 100 } });
      const pair = await generateBrowserKey();
      const channel = await openChannel(stack.service.url);
      const token = String((await mint(channel, pair, assistantID)).body.token);
      const conversationID = randomUUID();
      const headers = { authorization: `Bearer ${token}`, "content-type": "application/octet-stream", "x-document-name": "notes.txt", [browserKeyHeader]: await proof(pair, channel, assistantID, { purpose: "request" }) };
      expect(await sealed(channel, "PUT", documentPath(assistantID, conversationID, randomUUID()), headers, "x".repeat(101))).toMatchObject({ status: 409, body: { error: "attachmentExceedsAssistantBudget" } });
      const database = new pg.Pool({ connectionString: databaseURL, max: 1 });
      try {
        const { rows } = await database.query("SELECT count(*)::int AS count FROM conversations WHERE conversation_id = $1", [conversationID]);
        expect(rows[0]).toEqual({ count: 0 });
      } finally {
        await database.end();
      }
    } finally {
      owner.close();
    }
  });
});

describe("the access mode of an Assistant", () => {
  beforeEach(() => start());

  it("is endUser unless an Assistant without a backend is created explicitly", async () => {
    expect((await call<TestAssistant>(stack.service.url, "GET", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key })).body.document).toMatchObject({ access: "endUser" });
    expect(assistant.document).toMatchObject({ access: "noBackend", publicAccess: true });
    const withSwitch = await call(stack.service.url, "POST", "/v1/assistants", { key: stack.key, body: testDocument({ publicAccess: true }) });
    expect(withSwitch).toMatchObject({ status: 400, body: { issues: [{ path: "publicAccess" }] } });
  });

  it("needs budgets, an origin and the switch, keeps Prompt Variables off, and takes attachments and dictation only under their own limits", async () => {
    const bare = testDocument({ access: "noBackend", dictation: true, allowedOrigins: [] });
    const refused = await call<{ issues: { path: string }[] }>(stack.service.url, "POST", "/v1/assistants", { key: stack.key, body: bare });
    expect(refused.status).toBe(400);
    expect(refused.body.issues.map((issue) => issue.path)).toEqual(["publicAccess", "limits.tokensPerDay", "limits.tokensPerMonth", "limits.concurrentTurns", "allowedOrigins", "prompt.variables", "limits.dictationSecondsPerDay", "limits.attachmentBytesPerDay", "limits.concurrentDocumentReads"]);
  });

  it("is checked by the dry run when the document names it", async () => {
    const check = (body: unknown) => call<{ issues?: { path: string }[] }>(stack.service.url, "POST", "/v1/assistants/check", { key: stack.key, body });
    expect((await check(publicDocument())).status).toBe(204);
    expect((await check(testDocument())).status).toBe(204);
    const refused = await check(testDocument({ access: "noBackend" }));
    expect([refused.status, refused.body.issues?.map((issue) => issue.path)]).toEqual([400, ["publicAccess", "limits.tokensPerDay", "limits.tokensPerMonth", "limits.concurrentTurns", "prompt.variables", "limits.attachmentBytesPerDay", "limits.concurrentDocumentReads"]]);
  });

  it("is needed by the dry run to check publicAccess, as at creation", async () => {
    const { access: _access, ...withoutAccess } = publicDocument();
    const refused = await call<{ issues?: { path: string }[] }>(stack.service.url, "POST", "/v1/assistants/check", { key: stack.key, body: withoutAccess });
    expect([refused.status, refused.body.issues?.map((issue) => issue.path)]).toEqual([400, ["publicAccess"]]);
    expect((await call(stack.service.url, "POST", "/v1/assistants", { key: stack.key, body: withoutAccess })).status).toBe(400);
  });

  it("writes the repair of an unreadable Assistant only while the row is the one it read", async () => {
    const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
    const other = await database.connect();
    const path = `/v1/assistants/${stack.assistant.assistantID}`;
    try {
      await database.query("UPDATE assistants SET document = $2 WHERE assistant_id = $1", [stack.assistant.assistantID, Buffer.from([1, 2, 3])]);
      await other.query("BEGIN");
      const blocker = await other.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await other.query("UPDATE assistants SET updated_at = updated_at + interval '1 second' WHERE assistant_id = $1", [stack.assistant.assistantID]);
      const repair = call(stack.service.url, "PUT", path, { key: stack.key, body: testDocument({ name: "late repair", access: "endUser" }) });
      await waitFor(async () => (await database.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) AND query LIKE 'UPDATE assistants SET document%'", [blocker.rows[0]?.pid])).rows.length > 0);
      await other.query("COMMIT");
      expect(await repair).toMatchObject({ status: 409, body: { error: "assistantChanged" } });
      const { rows } = await database.query<{ document: Buffer }>("SELECT document FROM assistants WHERE assistant_id = $1", [stack.assistant.assistantID]);
      expect(rows[0]?.document).toEqual(Buffer.from([1, 2, 3]));
    } finally {
      other.release();
      await database.end();
    }
  });

  it("lets a full replacement repair an Assistant whose stored document no longer opens", async () => {
    const database = new pg.Pool({ connectionString: databaseURL });
    const corrupt = (assistantID: string) => database.query("UPDATE assistants SET document = $2 WHERE assistant_id = $1", [assistantID, Buffer.from([1, 2, 3])]);
    try {
      await corrupt(stack.assistant.assistantID);
      const repaired = await call<TestAssistant>(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ name: "repaired", access: "endUser" }) });
      expect(repaired).toMatchObject({ status: 200, body: { document: { name: "repaired", access: "endUser" } } });
      await corrupt(assistant.assistantID);
      const unreadable = await call(stack.service.url, "PUT", `/v1/assistants/${assistant.assistantID}/public-access`, { key: stack.key, body: { publicAccess: false } });
      expect([unreadable.status, unreadable.body]).toEqual([500, { error: "storedDataIntegrity" }]);
      const unnamed = await call<{ issues?: { path: string }[] }>(stack.service.url, "PUT", `/v1/assistants/${assistant.assistantID}`, { key: stack.key, body: testDocument({ name: "guessed" }) });
      expect([unnamed.status, unnamed.body.issues?.map((issue) => issue.path)]).toEqual([400, ["access"]]);
      const { publicAccess: _publicAccess, ...withoutSwitch } = publicDocument();
      const incomplete = await call<{ issues?: { path: string }[] }>(stack.service.url, "PUT", `/v1/assistants/${assistant.assistantID}`, { key: stack.key, body: withoutSwitch });
      expect([incomplete.status, incomplete.body.issues?.map((issue) => issue.path)]).toEqual([400, ["publicAccess"]]);
      const restored = await call<TestAssistant>(stack.service.url, "PUT", `/v1/assistants/${assistant.assistantID}`, { key: stack.key, body: publicDocument() });
      expect(restored).toMatchObject({ status: 200, body: { document: { access: "noBackend", publicAccess: true } } });
    } finally {
      await database.end();
    }
  });

  it("never changes, while a replacement without it keeps the mode and the switch", async () => {
    const path = `/v1/assistants/${assistant.assistantID}`;
    const { access, publicAccess, ...withoutAccess } = publicDocument({ name: "renamed" });
    expect([access, publicAccess]).toEqual(["noBackend", true]);
    const kept = await call<TestAssistant>(stack.service.url, "PUT", path, { key: stack.key, body: withoutAccess });
    expect(kept).toMatchObject({ status: 200, body: { document: { name: "renamed", access: "noBackend", publicAccess: true } } });
    expect(await call(stack.service.url, "PUT", path, { key: stack.key, body: { ...withoutAccess, access: "endUser" } })).toMatchObject({ status: 409, body: { error: "accessModeImmutable" } });
    expect(await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ access: "noBackend" }) })).toMatchObject({ status: 409, body: { error: "accessModeImmutable" } });
    expect(await call(stack.service.url, "PUT", path, { key: stack.key, body: { ...withoutAccess, publicAccess: false } })).toMatchObject({ status: 200, body: { document: { publicAccess: false } } });
    const unsafe = await call(stack.service.url, "PUT", path, { key: stack.key, body: { ...withoutAccess, limits: { tokensPerEndUserPerDay: 10, concurrentTurnsPerEndUser: 1 } } });
    expect(unsafe).toMatchObject({ status: 400, body: { error: "invalidRequest" } });
  });

  it("keeps the switch through a replacement without it only while the row is the one it read", async () => {
    const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
    const other = await database.connect();
    const { access: _access, publicAccess: _publicAccess, ...withoutAccess } = publicDocument({ name: "late rename" });
    try {
      await other.query("BEGIN");
      const { rows } = await other.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await other.query("UPDATE assistants SET updated_at = updated_at + interval '1 second' WHERE assistant_id = $1", [assistant.assistantID]);
      const replace = call(stack.service.url, "PUT", `/v1/assistants/${assistant.assistantID}`, { key: stack.key, body: withoutAccess });
      await waitFor(async () => (await database.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) AND query LIKE 'UPDATE assistants SET document%'", [rows[0]?.pid])).rows.length > 0);
      await other.query("COMMIT");
      expect(await replace).toMatchObject({ status: 409, body: { error: "assistantChanged" } });
    } finally {
      other.release();
      await database.end();
    }
  });
});

describe("the realtime starts of an Assistant without a backend", () => {
  beforeEach(() => start());

  async function startRealtime(channel: TestChannel, assistantID: string, headers: Record<string, string>): Promise<Sealed> {
    return sealed(channel, "PUT", realtimeDictationPath(assistantID, randomUUID()), { ...headers, "content-type": "application/json" }, JSON.stringify({ language: "fr-FR", roomBytes: 16_384 }));
  }

  async function visitor(assistantID: string): Promise<{ channel: TestChannel; headers: Record<string, string> }> {
    const channel = await openChannel(stack.service.url);
    const pair = await generateBrowserKey();
    const token = String((await mint(channel, pair, assistantID)).body.token);
    return { channel, headers: { authorization: `Bearer ${token}`, [browserKeyHeader]: await proof(pair, channel, assistantID, { purpose: "request" }) } };
  }

  async function backendStart(serviceURL: string, apiKey: string, assistantID: string): Promise<number> {
    const { token } = await mintSessionToken({ serviceURL, apiKey, assistantID, endUserID: randomUUID() });
    return (await startRealtime(await openChannel(serviceURL), assistantID, { authorization: `Bearer ${token}` })).status;
  }

  it("bounds the starts of its visitors by its own bucket, so another Assistant of the Organization and another Organization still start", { timeout: 60_000 }, async () => {
    const limits = { ...(publicDocument().limits as object), dictationSecondsPerDay: 600 };
    const open = await createTestAssistant(stack.service.url, stack.key, publicDocument({ dictation: true, realtimeDictation: true, limits }));
    for (let key = 0; key < 2; key += 1) {
      const { channel, headers } = await visitor(open.assistantID);
      for (let count = 0; count < 6; count += 1) {
        expect((await sealed(channel, "DELETE", realtimeDictationPath(open.assistantID, randomUUID()), headers)).status).toBe(204);
      }
    }
    const { channel, headers } = await visitor(open.assistantID);
    const refused = await startRealtime(channel, open.assistantID, headers);
    expect([refused.status, refused.headers["retry-after"], refused.body.error]).toEqual([429, "5", "tooManyStarts"]);
    expect((await sealed(channel, "DELETE", realtimeDictationPath(open.assistantID, randomUUID()), headers)).body.error).toBe("tooManyStarts");
    const sibling = await createTestAssistant(stack.service.url, stack.key, testDocument({ dictation: true, realtimeDictation: true }));
    expect(await backendStart(stack.service.url, stack.key, sibling.assistantID)).toBe(200);
    const other = await createTestOrganization(stack.service.url, "Other", newClerkOrganizationID());
    const otherAssistant = await createTestAssistant(stack.service.url, other.apiKey.key, testDocument({ dictation: true, realtimeDictation: true }));
    expect(await backendStart(stack.service.url, other.apiKey.key, otherAssistant.assistantID)).toBe(200);
  });

  it("answers a spent allowance with dictationBudgetExhausted, each attempt counted against the Assistant's bucket", { timeout: 60_000 }, async () => {
    const database = new pg.Pool({ connectionString: databaseURL, max: 1 });
    const limits = { ...(publicDocument().limits as object), dictationSecondsPerDay: 1 };
    const open = await createTestAssistant(stack.service.url, stack.key, publicDocument({ dictation: true, realtimeDictation: true, limits }));
    try {
      await database.query("INSERT INTO dictation_usage (organization_id, assistant_id, day, operation_id, seconds) VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date, $3, 1)", [stack.organization.organizationID, open.assistantID, randomUUID()]);
    } finally {
      await database.end();
    }
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const { channel, headers } = await visitor(open.assistantID);
      expect((await startRealtime(channel, open.assistantID, headers)).body.error).toBe("dictationBudgetExhausted");
    }
    const { channel, headers } = await visitor(open.assistantID);
    expect((await startRealtime(channel, open.assistantID, headers)).body.error).toBe("tooManyStarts");
  });
});

describe("the clips of an Assistant without a backend", () => {
  const webmClip = new Uint8Array(readFileSync(new URL("../../../../evals/dictation/data/clips/en-1-sarah.webm", import.meta.url)));

  beforeEach(() => start({ transcription: { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", timeoutMs: 5_000 } }));

  async function dictating(dictationSecondsPerDay = 600): Promise<string> {
    const limits = { ...(publicDocument().limits as object), dictationSecondsPerDay };
    return (await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "public clips", dictation: true, realtimeDictation: true, limits }))).assistantID;
  }

  async function visitor(assistantID: string): Promise<{ channel: TestChannel; headers: Record<string, string> }> {
    const channel = await openChannel(stack.service.url);
    const pair = await generateBrowserKey();
    const token = String((await mint(channel, pair, assistantID)).body.token);
    return { channel, headers: { authorization: `Bearer ${token}`, [browserKeyHeader]: await proof(pair, channel, assistantID, { purpose: "request" }) } };
  }

  async function clip(assistantID: string, bytes: Uint8Array, caller?: { channel: TestChannel; headers: Record<string, string> }): Promise<Sealed> {
    const { channel, headers } = caller ?? (await visitor(assistantID));
    return sealed(channel, "POST", dictationPath(assistantID), { ...headers, "content-type": "audio/webm" }, bytes);
  }

  async function usage(assistantID: string): Promise<number[]> {
    const database = new pg.Pool({ connectionString: databaseURL, max: 1 });
    try {
      const { rows } = await database.query<{ seconds: number }>("SELECT seconds FROM dictation_usage WHERE assistant_id = $1 ORDER BY seconds", [assistantID]);
      return rows.map((row) => row.seconds);
    } finally {
      await database.end();
    }
  }

  it("takes each clip from a bucket of the Assistant apart from its realtime starts, 30 in a row, then answers busy with a retry time", { timeout: 60_000 }, async () => {
    await stack.close();
    const slow = { burst: 30, perSecond: 0.001 };
    await start({ transcription: { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", timeoutMs: 5_000 }, dictationStartRates: { ...defaultStartRates, publicAssistant: { burst: 12, perSecond: 0.001 }, publicClip: slow } });
    const assistantID = await dictating();
    for (let key = 0; key < 2; key += 1) {
      const { channel, headers } = await visitor(assistantID);
      for (let count = 0; count < 6; count += 1) {
        expect((await sealed(channel, "DELETE", realtimeDictationPath(assistantID, randomUUID()), headers)).status).toBe(204);
      }
    }
    const caller = await visitor(assistantID);
    expect((await sealed(caller.channel, "DELETE", realtimeDictationPath(assistantID, randomUUID()), caller.headers)).body.error).toBe("tooManyStarts");
    for (let count = 0; count < 30; count += 1) {
      expect((await clip(assistantID, new Uint8Array(0), caller)).body.error).toBe("invalidClip");
    }
    const refused = await clip(assistantID, webmClip, caller);
    expect([refused.status, refused.body.error]).toEqual([503, "busy"]);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(1 / slow.perSecond - 60);
    expect(stack.fake.transcriptions).toHaveLength(0);
  });

  it("holds at most 4 clips in flight for the whole Assistant, and refuses the next ones as busy before they hold seconds or take from the bucket", { timeout: 60_000 }, async () => {
    const assistantID = await dictating();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    stack.fake.set({ transcriber: () => held.then(() => ({ status: 200, body: { text: "Hello there", model: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", usage: { seconds: 3, cost: 0 } } })) });
    const callers = await Promise.all(Array.from({ length: 5 }, () => visitor(assistantID)));
    const running = callers.slice(0, 4).map((caller) => clip(assistantID, webmClip, caller));
    await waitFor(() => stack.fake.transcriptions.length === 4);
    for (let count = 0; count < 40; count += 1) {
      const refused = await clip(assistantID, new Uint8Array(0), callers[4]);
      expect([refused.status, refused.headers["retry-after"], refused.body.error]).toEqual([503, "1", "busy"]);
    }
    release();
    expect((await Promise.all(running)).map((answer) => answer.status)).toEqual([200, 200, 200, 200]);
    for (let count = 0; count < 15; count += 1) {
      expect((await clip(assistantID, new Uint8Array(0), callers[4])).body.error).toBe("invalidClip");
    }
    expect(await usage(assistantID)).toEqual([3, 3, 3, 3]);
    expect((await clip(assistantID, webmClip, callers[4])).status).toBe(200);
  });

  it("charges a clip whose answer is unknown an estimate from its size, 1 second for every 750 bytes, within what the allowance leaves", { timeout: 60_000 }, async () => {
    const assistantID = await dictating();
    stack.fake.set({ transcriber: () => ({ status: 200, body: { unreadable: true } }) });
    expect(await clip(assistantID, webmClip)).toMatchObject({ status: 502, body: { error: "dictationUnavailable" } });
    expect(await usage(assistantID)).toEqual([Math.ceil(webmClip.length / 750)]);
    const small = await dictating(50);
    expect(await clip(small, webmClip)).toMatchObject({ status: 502, body: { error: "dictationUnavailable" } });
    expect(await usage(small)).toEqual([50]);
  });
});
