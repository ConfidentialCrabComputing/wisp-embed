import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { stderrSink } from "../../src/log.js";
import { turnPath } from "@usewisp/embed-protocol/turn";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { call, operatorToken, publicDocument, secretOf, testDocument } from "../helpers/api.js";
import type { CallOptions, CreatedKey, TestAssistant } from "../helpers/api.js";
import { serviceCredential } from "../helpers/fakeProxy.js";
import { errorMarker } from "../helpers/fakeStreams.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { sweep } from "../helpers/storage.js";
import type { Scenario } from "../helpers/fakeStreams.js";
import { modelRequests, postTurn, rawFrames, startStack } from "../helpers/stack.js";
import { browserEndUserID, browserKeyHeader, browserSessionTokenPath, generateBrowserKey, publicKeyOf, signProof } from "@usewisp/embed-protocol/browserKey";
import { fromB64u, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { exchange, openChannel } from "../helpers/fakeEnclave.js";
import { withMessageID } from "../helpers/messageIDs.js";
import type { Stack } from "../helpers/stack.js";

const userMarker = "MARKER-USER-MESSAGE-91c2";
const replyMarker = "MARKER-MODEL-REPLY-44de";
const promptMarker = "MARKER-PROMPT-7f31";
const scenarios: Scenario[] = ["reply", "unavailable", "html", "badMetadata", "malformedChunk", "inBandError", "dropMidStream", "stall"];

const fresh = isolatedDatabase("wisp_embed_leaks");
let stack: Stack;
let captured: string[];

beforeAll(async () => {
  await fresh.create();
});

afterAll(async () => {
  await fresh.drop();
});

beforeEach(async () => {
  captured = [];
  const capture = (...parts: unknown[]) => {
    captured.push(parts.map(String).join(" "));
    return true;
  };
  vi.spyOn(process.stderr, "write").mockImplementation(capture);
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(capture);
  }
  stack = await startStack({ databaseURL: fresh.url }, stderrSink);
});

afterEach(async () => {
  await stack.close();
  vi.restoreAllMocks();
});

describe("content and credentials stay out of logs, paths, headers and the browser stream", () => {
  it("never writes a marker or a token to any output, path or header", async () => {
    for (const scenario of scenarios) {
      stack.fake.set({ scenario, deltas: [`Sure ${replyMarker}`] });
      await stack.conversation.sendMessage(`Please ${userMarker}`);
    }
    await stack.client.listConversations();
    await stack.conversation.read();
    await stack.client.deleteConversation(stack.conversation.conversationID);
    const cacheKeys = modelRequests(stack.fake).map((request) => String(request.headers["x-wisp-cache-key"] ?? "")).filter(Boolean);
    const secondProviderAfterUnavailable = 1;
    expect(cacheKeys.length).toBe(scenarios.length + secondProviderAfterUnavailable);
    const output = captured.join("\n");
    expect(output).toContain('"route":"tunnel"');
    for (const secret of [userMarker, replyMarker, errorMarker, serviceCredential, ...cacheKeys]) {
      expect(output).not.toContain(secret);
    }
    const visible = [...stack.sdkRequests.map((request) => `${request.url} ${request.headers} ${request.responseHeaders}`), ...stack.fake.requests.map((request) => `${request.path} ${JSON.stringify(request.headers)}`)].join("\n");
    for (const marker of [userMarker, replyMarker, errorMarker]) {
      expect(visible).not.toContain(marker);
    }
  });

  it("never writes a Browser Key, its proofs, its End User ID or its token to any output, header or the model provider", async () => {
    const created = await call<TestAssistant>(stack.service.url, "POST", "/v1/assistants", { key: stack.key, body: publicDocument() });
    const assistantID = created.body.assistantID;
    const pair = await generateBrowserKey();
    const publicKey = await publicKeyOf(pair);
    const channel = await openChannel(stack.service.url);
    const channelID = fromB64u(channel.channelID) ?? new Uint8Array(0);
    const mintProof = await signProof(pair, "sessionToken", channelID, assistantID);
    const minted = await exchange(channel, 1, { method: "POST", path: browserSessionTokenPath(assistantID), headers: { "content-type": "application/json", [browserKeyHeader]: mintProof } }, new TextEncoder().encode("{}"));
    const token = String((JSON.parse(minted.text) as { token: string }).token);
    const requestProof = await signProof(pair, "request", channelID, assistantID);
    const turnBody = new TextEncoder().encode(withMessageID(JSON.stringify({ message: { text: "Hi" }, createsConversation: true })));
    const turn = await exchange(channel, 2, { method: "POST", path: turnPath(assistantID, randomUUID()), headers: { "content-type": "application/json", authorization: `Bearer ${token}`, [browserKeyHeader]: requestProof } }, turnBody);
    expect(turn.text).toContain("turn.completed");
    const outer: string[] = [];
    const innerBefore = stack.innerRequests.length;
    const client = createAssistantClient({
      serviceURL: stack.service.url,
      assistantID,
      verification: "off",
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        outer.push(`${String(input)} ${JSON.stringify(init?.headers ?? {})} ${JSON.stringify([...response.headers])}`);
        return response;
      },
    });
    await client.startConversation().sendMessage("Hi");
    client.close();
    const sdkInner = stack.innerRequests.slice(innerBefore);
    const sdkProofs = sdkInner.map((request) => request.headers[browserKeyHeader]).filter((proof) => proof !== undefined);
    const sdkTokens = sdkInner.map((request) => request.headers.authorization?.replace(/^Bearer /, "")).filter((sdkToken) => sdkToken !== undefined);
    const sdkKeys = new Set(sdkProofs.map((proof) => proof.split(".")[0] ?? ""));
    expect(sdkKeys.size).toBe(1);
    const [sdkKey] = sdkKeys;
    expect(sdkKey).toHaveLength(87);
    expect([sdkProofs.length >= 2, sdkTokens.length > 0]).toEqual([true, true]);
    const sdkSecrets = [sdkKey ?? "", ...sdkProofs.map((proof) => proof.split(".")[1] ?? ""), await browserEndUserID(stack.organization.organizationID, assistantID, fromB64u(sdkKey ?? "") ?? new Uint8Array(0)), ...sdkTokens];
    const secrets = [toB64u(publicKey), ...[mintProof, requestProof].map((proof) => proof.split(".")[1] ?? ""), await browserEndUserID(stack.organization.organizationID, assistantID, publicKey), token];
    const output = captured.join("\n");
    expect(output).toContain('"route":"tunnel"');
    expect(fromB64u(sdkKey ?? "")).toHaveLength(65);
    expect([...secrets, ...sdkSecrets].every((secret) => secret !== "")).toBe(true);
    for (const secret of [...secrets, ...sdkSecrets]) {
      expect(output).not.toContain(secret);
      expect(outer.join("\n")).not.toContain(secret);
      expect(JSON.stringify(stack.fake.requests)).not.toContain(secret);
    }
  });

  it("sends the browser only numbered events, never an upstream body, usage or token", async () => {
    for (const scenario of scenarios) {
      stack.fake.set({ scenario, deltas: ["Sure"] });
      const response = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), JSON.stringify({ message: { text: "Hi" }, createsConversation: true }), await stack.token());
      const body = await response.text();
      const events = rawFrames(body).map((frame) => frame.event);
      expect(events.map((event) => event.seq)).toEqual(events.map((_event, index) => index + 1));
      expect(events.filter((event) => event.kind === "turn.completed" || event.kind === "turn.failed").map((event) => event.seq)).toEqual([events.length]);
      const seen = `${JSON.stringify([...response.headers])}\n${body}`;
      for (const leak of [errorMarker, "usage", "prompt_tokens", "resolved_", "Bearer", serviceCredential]) {
        expect(seen).not.toContain(leak);
      }
    }
  });

  it("never writes an API key or prompt content to any output, path or header", async () => {
    const visible: string[] = [];
    const request = async <T>(method: string, path: string, options: CallOptions) => {
      const response = await call<T>(stack.service.url, method, path, options);
      visible.push(`${method} ${path} ${JSON.stringify([...response.headers])}`);
      return response;
    };
    const prompt = { template: `Answer as ${promptMarker} for {{plan}}.`, variables: ["plan"] };
    const assistant = await request<TestAssistant>("POST", "/v1/assistants", { key: stack.key, body: testDocument({ name: promptMarker, prompt }) });
    const itemPath = `/v1/assistants/${assistant.body.assistantID}`;
    const created = await request<CreatedKey>("POST", "/v1/api-keys", { key: stack.key, body: { name: promptMarker } });
    const scoped = await request<CreatedKey>("POST", "/v1/api-keys", { key: stack.key, body: { name: "scoped", assistantIDs: [assistant.body.assistantID] } });
    await request("GET", "/v1/assistants", { key: created.body.key });
    await request("GET", itemPath, { key: scoped.body.key });
    await request("PUT", itemPath, { key: scoped.body.key, body: testDocument({ name: `${promptMarker}-2`, prompt }) });
    await request("PUT", itemPath, { key: scoped.body.key, body: testDocument({ name: promptMarker, prompt, retentionMinutes: 1 }) });
    await request("POST", "/v1/api-keys", { key: scoped.body.key, body: { name: promptMarker } });
    await request("GET", "/v1/api-keys", { key: created.body.key });
    await request("DELETE", `/v1/api-keys/${created.body.keyID}`, { key: stack.key });
    await request("GET", "/v1/assistants", { key: created.body.key });
    await request("GET", "/v1/assistants", { key: `${scoped.body.key.slice(0, -1)}0` });
    const sessionToken = (await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: assistant.body.assistantID, endUserID: "leak-test", promptVariables: { plan: "basic" } })).token;
    const conversationID = randomUUID();
    for (const scenario of scenarios) {
      stack.fake.set({ scenario, deltas: ["Sure"] });
      const turn = await postTurn(stack.service.url, turnPath(assistant.body.assistantID, conversationID), JSON.stringify({ message: { text: "Hi" }, createsConversation: true }), sessionToken);
      await turn.text();
      visible.push(`POST ${turnPath(assistant.body.assistantID, conversationID)} ${JSON.stringify([...turn.headers])}`);
    }
    const keys = [stack.key, created.body.key, scoped.body.key];
    const secrets = [...keys, ...keys.map(secretOf)];
    const output = captured.join("\n");
    expect(output).toContain('"route":"tunnel"');
    const channelRecords = output.split("\n").filter((line) => line.includes('"route":"tunnel"') || line.includes('"route":"handshake"'));
    expect([output.includes("/v1/"), channelRecords.some((line) => line.includes('"outcome"'))]).toEqual([false, false]);
    await request("PUT", `/v1/operator/organizations/${stack.organization.organizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: 1 } });
    for (const secret of [...secrets, promptMarker, operatorToken]) {
      expect(output).not.toContain(secret);
      expect(visible.join("\n")).not.toContain(secret);
    }
    const proxySeen = JSON.stringify(stack.fake.requests);
    expect(proxySeen).toContain(promptMarker);
    expect(JSON.stringify(stack.fake.requests.map((proxyRequest) => [proxyRequest.path, proxyRequest.headers]))).not.toContain(promptMarker);
    for (const secret of secrets) {
      expect(proxySeen).not.toContain(secret);
    }
  });

  it("keeps Session Tokens, End User and usage group IDs and Prompt Variables out of outputs, URLs and headers", async () => {
    const endUserMarker = "MARKER-END-USER-31ab";
    const groupMarker = "MARKER-USAGE-GROUP-8c4d";
    const variableName = "markerVariable7f2c";
    const variableMarker = "MARKER-VARIABLE-5d0e";
    const prompt = { template: `You help on {{${variableName}}}.`, variables: [variableName] };
    const assistant = await call<TestAssistant>(stack.service.url, "POST", "/v1/assistants", { key: stack.key, body: testDocument({ prompt }) });
    const seen: string[] = [];
    const presented: string[] = [];
    const recording: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      seen.push(`${String(input)} ${JSON.stringify(init?.headers ?? {})} ${JSON.stringify([...response.headers])}`);
      return response;
    };
    const server = createServerClient({ serviceURL: stack.service.url, apiKey: stack.key, verification: "off", fetch: recording });
    const getSessionToken = async () => {
      const minted = await server.mintSessionToken({ assistantID: assistant.body.assistantID, endUserID: endUserMarker, usageGroupID: groupMarker, promptVariables: { [variableName]: variableMarker } });
      presented.push(minted.token);
      return minted;
    };
    const client = createAssistantClient({ verification: "off", serviceURL: stack.service.url, assistantID: assistant.body.assistantID, getSessionToken, fetch: recording });
    const conversation = client.startConversation();
    for (const scenario of ["reply", "unavailable", "inBandError"] as const) {
      stack.fake.set({ scenario });
      await conversation.sendMessage("Hi");
    }
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 14 * 60 * 1000);
    await conversation.sendMessage("after a renewal");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
    const expiredAnswer = await postTurn(stack.service.url, turnPath(assistant.body.assistantID, conversation.conversationID), "{}", [...new Set(presented)][1] ?? "", { origin: "https://app.example.com" });
    expect(expiredAnswer.status).toBe(401);
    seen.push(`${JSON.stringify([...expiredAnswer.headers])} ${await expiredAnswer.text()}`);
    const usage = await server.request({ method: "POST", path: "/v1/usage/end-users", body: { from: "2026-03-01", to: "2026-03-02", endUserIDs: [endUserMarker], usageGroupIDs: [groupMarker] } });
    expect(usage instanceof Response && usage.status).toBe(200);
    const limit = await server.request({ method: "PUT", path: "/v1/usage-groups/limit", body: { usageGroupID: groupMarker, monthlyTokenLimit: 1_000_000 } });
    const groups = await server.request({ method: "POST", path: "/v1/usage-groups/read", body: { usageGroupIDs: [groupMarker] } });
    const groupReport = await server.request({ method: "POST", path: "/v1/usage-groups/report", body: { from: "2026-03-01", to: "2026-03-02", usageGroupIDs: [groupMarker] } });
    expect([limit, groups, groupReport].map((answer) => answer instanceof Response && answer.status)).toEqual([200, 200, 200]);
    client.close();
    server.close();
    expect(new Set(presented).size).toBe(2);
    const output = captured.join("\n");
    for (const secret of [...presented, endUserMarker, groupMarker, variableName, variableMarker]) {
      expect(output).not.toContain(secret);
      expect(seen.join("\n")).not.toContain(secret);
      expect(JSON.stringify(stack.fake.requests.map((request) => [request.path, request.headers]))).not.toContain(secret);
    }
    const proxyBodies = JSON.stringify(stack.fake.requests.map((request) => request.body));
    expect(proxyBodies).toContain(variableMarker);
    expect(proxyBodies).not.toContain(endUserMarker);
    expect(proxyBodies).not.toContain(groupMarker);
    for (const token of presented) {
      expect(proxyBodies).not.toContain(token);
    }
  });

  it("keeps dictated audio and transcripts out of every table and output, and changes no row but the ledger's", async () => {
    const transcript = "DictatedTranscriptMarker-5d1e";
    const clip = new Uint8Array(readFileSync(new URL("../../../../evals/dictation/data/clips/en-1-sarah.webm", import.meta.url)));
    const database = new pg.Pool({ connectionString: fresh.url, max: 1 });
    try {
      await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ dictation: true }) });
      const counts = async () =>
        (await database.query<{ name: string }>("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'usage_records' ORDER BY 1")).rows.map(
          async ({ name }) => `${name} ${(await database.query<{ count: string }>(`SELECT count(*)::text AS count FROM "${name}"`)).rows[0]?.count}`,
        );
      const before = await Promise.all(await counts());
      const answers = [
        { status: 200, body: { text: transcript, model: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", usage: { seconds: 3.7, cost: 0 } } },
        { status: 502, body: { code: "unverified", error: transcript } },
      ];
      const seen: number[] = [];
      for (const answer of answers) {
        stack.fake.set({ transcriber: () => answer });
        const response = await serviceFetch(`${stack.service.url}/v1/assistants/${stack.assistant.assistantID}/dictations`, {
          method: "POST",
          headers: { "content-type": "audio/webm", authorization: `Bearer ${await stack.token()}` },
          body: clip,
        });
        seen.push(response.status);
        await response.text();
      }
      expect(seen).toEqual([200, 502]);
      const audio = Buffer.from(clip.subarray(200, 248));
      expect(await sweep(database, [transcript, audio])).toEqual([]);
      const output = captured.join("\n");
      expect(output).not.toContain(transcript);
      expect(output).not.toContain(audio.toString("base64"));
      expect(output).not.toContain(audio.toString("hex"));
      expect(await Promise.all(await counts())).toEqual(before);
      expect((await database.query("SELECT kind FROM usage_records WHERE kind = 'dictation'")).rows).toHaveLength(1);
    } finally {
      await database.end();
    }
  });
});
