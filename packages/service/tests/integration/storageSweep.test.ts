import { createAssistantClient } from "@usewisp/embed-sdk/client";
import { mintSessionToken } from "../helpers/sealed.js";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openEntry, openTitle } from "../../src/entryCodec.js";
import type { ServiceLogRecord } from "../../src/log.js";
import { createKeyring, deriveKey } from "../../src/rootKey.js";
import { StoredDataIntegrityError } from "../../src/sealedBox.js";
import type { RunningService } from "../../src/service.js";
import { sealSessionToken, sessionTokenPurpose } from "../../src/sessionTokens.js";
import { call, createTestAssistant, createTestKey, createTestOrganization, testDocument, newClerkOrganizationID } from "../helpers/api.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import type { FakeProxy } from "../helpers/fakeProxy.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { imageFixtures } from "../../../protocol/tests/fixtures/images.js";
import { invoicePNG } from "../helpers/images.js";
import { recordQueries, sweep } from "../helpers/storage.js";
import { rootKey, serviceConfig, startTestService, waitFor } from "../helpers/stack.js";
import { serviceFetch } from "../helpers/sealed.js";

const fresh = isolatedDatabase("wisp_embed_sweep");
const markers = {
  organization: "OrgMarker-4b1d",
  apiKey: "KeyMarker-77ce",
  assistant: "AssistantMarker-e02a",
  prompt: "PromptMarker-5f3c",
  origin: "originmarker-91ab",
  message: "MessageMarker-a8e4",
  reply: "ReplyMarker-c2d9",
  title: "TitleMarker-6e0f",
  endUser: "EndUserMarker-3a7b",
  variable: "VariableMarker-d41c",
  contextualUpdate: "PageContextMarker-19b2",
};
const clearLabels = ["endUserMessage", "assistantMessage", "turnFailed", "provisional", "generated", "dashboard"];

let database: pg.Pool;
let fake: FakeProxy;
let services: RunningService[] = [];
const logs: ServiceLogRecord[] = [];

async function start(root: Buffer = rootKey): Promise<RunningService> {
  const service = await startTestService(serviceConfig(fake, { databaseURL: fresh.url, rootKey: root }), (record) => logs.push(record));
  services.push(service);
  return service;
}

async function stopAll(): Promise<void> {
  for (const service of services) {
    await service.close();
  }
  services = [];
}

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 2 });
});

afterAll(async () => {
  await database.end();
  await fresh.drop();
});

beforeEach(async () => {
  fake = await startFakeProxy();
});

afterEach(async () => {
  await stopAll();
  await fake.close();
});

describe("what PostgreSQL holds", () => {
  it("contains no content, name, End User id, entry kind or image bytes in any column, and never receives them as statement text or parameters", async () => {
    const service = await start();
    const queries = recordQueries();
    try {
      const organization = await createTestOrganization(service.url, markers.organization, newClerkOrganizationID());
      const key = organization.apiKey.key;
      await createTestKey(service.url, key, { name: markers.apiKey, assistantIDs: null });
      const prompt = { template: `${markers.prompt} for the {{plan}} plan.`, variables: ["plan"] };
      const document = testDocument({ name: markers.assistant, prompt, allowedOrigins: [`https://${markers.origin}.example`] });
      const { assistantID } = await createTestAssistant(service.url, key, document);
      const getSessionToken = () => mintSessionToken({ serviceURL: service.url, apiKey: key, assistantID, endUserID: markers.endUser, promptVariables: { plan: markers.variable } });
      const client = createAssistantClient({ verification: "off", serviceURL: service.url, assistantID, getSessionToken });
      const conversation = client.startConversation({ contextualUpdates: [`${markers.contextualUpdate} created`] });
      await conversation.addContextualUpdate(`${markers.contextualUpdate} added`);
      fake.set({ deltas: [markers.reply], titleDeltas: [markers.title] });
      const images = [new Blob([invoicePNG], { type: "image/png" }), new Blob([imageFixtures.baselineJPEG], { type: "image/jpeg" }), new Blob([imageFixtures.lossyWEBP], { type: "image/webp" })];
      expect(await conversation.sendMessage(`${markers.message} first`, { contextualUpdates: [`${markers.contextualUpdate} sent`], images })).toEqual({ status: "completed", text: markers.reply });
      await waitFor(async () => (await client.listConversations()).conversations[0]?.title === markers.title);
      fake.set({ scenario: "unavailable" });
      expect(await conversation.sendMessage(`${markers.message} second`)).toMatchObject({ status: "failed" });
      client.close();
      const everything = [...Object.values(markers), ...clearLabels, organization.apiKey.name];
      expect(await sweep(database, everything)).toEqual([]);
      expect(queries.hits(everything)).toEqual([]);
      const signatures = [invoicePNG.subarray(0, 16), invoicePNG.subarray(2_000, 2_032), Buffer.from(imageFixtures.baselineJPEG.subarray(0, 11)), Buffer.from(imageFixtures.lossyWEBP.subarray(8, 16))];
      expect(await sweep(database, signatures)).toEqual([]);
      expect(queries.hits(signatures)).toEqual([]);
      expect((await database.query("SELECT 1 FROM conversation_images")).rows).toHaveLength(3);
      expect(queries.hits([organization.organizationID])).toEqual([organization.organizationID]);
      await database.query(`CREATE TABLE sweep_probe AS SELECT convert_to('ProbeMarker', 'UTF8') AS data, 'ProbeText' AS label, encode(convert_to('{"endUserID":"ProbeBase64"}', 'UTF8'), 'base64') AS encoded, $1::bytea AS image`, [invoicePNG.subarray(0, 64)]);
      expect(await sweep(database, [organization.organizationID, "ProbeMarker", "ProbeText", "ProbeBase64", invoicePNG.subarray(0, 16)])).toEqual([
        `api_keys: ${organization.organizationID}`,
        `approved_members: ${organization.organizationID}`,
        `assistants: ${organization.organizationID}`,
        `contextual_updates: ${organization.organizationID}`,
        `conversation_entries: ${organization.organizationID}`,
        `conversation_images: ${organization.organizationID}`,
        `conversations: ${organization.organizationID}`,
        `enrollment_requests: ${organization.organizationID}`,
        `organizations: ${organization.organizationID}`,
        "sweep_probe: ProbeMarker",
        "sweep_probe: ProbeText",
        "sweep_probe: ProbeBase64",
        `sweep_probe: ${invoicePNG.subarray(0, 16).toString("hex")}`,
        `usage_records: ${organization.organizationID}`,
      ]);
      await database.query("DROP TABLE sweep_probe");
      expect(JSON.stringify(logs)).not.toMatch(new RegExp(Object.values(markers).join("|")));
    } finally {
      queries.restore();
    }
  });

  it("stores the same End User id under unlinkable hashes in two Organizations, and one hash across an Organization's Assistants", async () => {
    const service = await start();
    const hashes: string[] = [];
    for (const name of ["First", "Second"]) {
      const key = (await createTestOrganization(service.url, name, newClerkOrganizationID())).apiKey.key;
      for (const assistantName of ["a", "b"]) {
        const { assistantID } = await createTestAssistant(service.url, key, testDocument({ name: assistantName }));
        const client = createAssistantClient({ verification: "off", serviceURL: service.url, assistantID, getSessionToken: () => mintSessionToken({ serviceURL: service.url, apiKey: key, assistantID, endUserID: "shared-end-user" }) });
        const conversation = client.startConversation();
        await conversation.sendMessage("Hi");
        const { conversationID } = conversation;
        const { rows } = await database.query<{ hash: string }>("SELECT encode(end_user_hash, 'hex') AS hash FROM conversations WHERE conversation_id = $1", [conversationID]);
        hashes.push(rows[0]?.hash ?? "");
        client.close();
      }
    }
    expect(hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash))).toBe(true);
    expect([hashes[0] === hashes[1], hashes[2] === hashes[3], hashes[0] === hashes[2]]).toEqual([true, true, false]);
  });

  it("reads everything back after a restart with the same root, and nothing with another root", async () => {
    const before = await start();
    const organization = await createTestOrganization(before.url, "Restarted", newClerkOrganizationID());
    const key = organization.apiKey.key;
    const { assistantID } = await createTestAssistant(before.url, key);
    const subject = { organizationID: organization.organizationID, assistantID, endUserID: "restarted-end-user", promptVariables: { plan: "pro" } };
    const tokenFor = (serviceURL: string) => () => mintSessionToken({ serviceURL, apiKey: key, assistantID, endUserID: subject.endUserID, promptVariables: subject.promptVariables });
    const first = createAssistantClient({ verification: "off", serviceURL: before.url, assistantID, getSessionToken: tokenFor(before.url) });
    const conversation = first.startConversation();
    expect(await conversation.sendMessage("Remember this")).toMatchObject({ status: "completed" });
    await waitFor(async () => (await conversation.read()).title === "Hello world");
    const stored = await conversation.read();
    expect(stored.title).toBe("Hello world");
    first.close();
    await stopAll();

    const same = await start();
    const again = createAssistantClient({ verification: "off", serviceURL: same.url, assistantID, getSessionToken: tokenFor(same.url) });
    expect(await again.openConversation(conversation.conversationID).read()).toEqual(stored);
    expect((await call(same.url, "GET", `/v1/assistants/${assistantID}`, { key })).status).toBe(200);
    again.close();
    await stopAll();

    const otherRoot = Buffer.alloc(32, 3);
    const other = await start(otherRoot);
    const forged = sealSessionToken(deriveKey(otherRoot, sessionTokenPurpose), subject, Math.floor(Date.now() / 1000)).token;
    const read = await serviceFetch(`${other.url}/v1/assistants/${assistantID}/conversations/${conversation.conversationID}`, { headers: { authorization: `Bearer ${forged}` } });
    expect([read.status, await read.json()]).toEqual([500, { error: "storedDataIntegrity" }]);
    expect((await call(other.url, "GET", `/v1/assistants/${assistantID}`, { key })).status).toBe(401);
    const { rows } = await database.query<{ title: Buffer; hash: Buffer; content: Buffer }>(
      "SELECT c.title, c.end_user_hash AS hash, e.content FROM conversations c JOIN conversation_entries e USING (conversation_key) WHERE c.conversation_id = $1 AND e.sequence = 1",
      [conversation.conversationID],
    );
    const empty = Buffer.alloc(0);
    const { title, hash, content } = rows[0] ?? { title: empty, hash: empty, content: empty };
    const storedRow = { organizationID: organization.organizationID, assistantID, conversationID: conversation.conversationID, sequence: 1, endUserHash: hash, browserKeyDigest: null, holderHash: hash };
    const under = (root: Buffer) => ({ ...storedRow, endUserKey: createKeyring(root).endUserKey(storedRow.organizationID, hash) });
    expect(openEntry(under(rootKey), content).content).toEqual({ kind: "endUserMessage", text: "Remember this" });
    expect(() => openEntry(under(otherRoot), content)).toThrow(StoredDataIntegrityError);
    expect(() => openTitle(under(otherRoot), title)).toThrow(StoredDataIntegrityError);
  });
});
