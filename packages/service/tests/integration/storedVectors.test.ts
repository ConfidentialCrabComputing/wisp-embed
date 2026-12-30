import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifierOf, verifierPurpose } from "../../src/apiKeys.js";
import { migrate } from "../../src/migrate.js";
import { deriveKey } from "../../src/rootKey.js";
import { call, operatorToken } from "../helpers/api.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { serviceConfig, startTestService } from "../helpers/stack.js";
import {
  vectorAPIKeyID,
  vectorAssistantID,
  vectorConversationID,
  vectorEndUserHash,
  vectorEndUserID,
  vectorMessageID,
  vectorOrganizationID,
  vectorRoot,
  vectorSealedAPIKeyName,
  vectorSealedAssistant,
  vectorSealedEntry,
  vectorSealedMessageEntry,
  vectorSealedOrganizationName,
  vectorSealedPartialEntry,
  vectorSealedTitle,
  vectorSequence,
  vectorTurnID,
} from "../helpers/vectors.js";

const fresh = isolatedDatabase("wisp_embed_vectors");
const hex = (value: string) => Buffer.from(value, "hex");
let database: pg.Pool;

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 1 });
});

afterAll(async () => {
  await database.end();
  await fresh.drop();
});

describe("rows sealed by this storage format", () => {
  it("are read back from a fixed root: names, the Assistant document with its withdrawal notice, the title and an entry", async () => {
    await migrate(fresh.url);
    const keyID = vectorAPIKeyID;
    const secret = "B".repeat(43);
    const verifier = verifierOf(deriveKey(vectorRoot, verifierPurpose), { keyID, organizationID: vectorOrganizationID, assistantIDs: null }, secret);
    await database.query("INSERT INTO organizations (organization_id, name, monthly_token_limit, approved_at) VALUES ($1, $2, 1000, now())", [vectorOrganizationID, hex(vectorSealedOrganizationName)]);
    await database.query("INSERT INTO api_keys (key_id, organization_id, name, verifier) VALUES ($1, $2, $3, $4)", [keyID, vectorOrganizationID, hex(vectorSealedAPIKeyName), verifier]);
    await database.query("INSERT INTO assistants (assistant_id, organization_id, document) VALUES ($1, $2, $3)", [vectorAssistantID, vectorOrganizationID, hex(vectorSealedAssistant)]);
    await database.query("INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title, last_message_at) VALUES ($1, $2, $3, $4, $5, now())", [
      vectorConversationID,
      vectorOrganizationID,
      vectorAssistantID,
      hex(vectorEndUserHash),
      hex(vectorSealedTitle),
    ]);
    await database.query("INSERT INTO conversation_entries (conversation_key, sequence, organization_id, content) SELECT conversation_key, $2, $3, $4 FROM conversations WHERE conversation_id = $1", [vectorConversationID, vectorSequence, vectorOrganizationID, hex(vectorSealedEntry)]);
    for (const [sequence, sealed] of [[vectorSequence + 1, vectorSealedMessageEntry], [vectorSequence + 2, vectorSealedPartialEntry]] as const) {
      await database.query("INSERT INTO conversation_entries (conversation_key, sequence, organization_id, content) SELECT conversation_key, $2, $3, $4 FROM conversations WHERE conversation_id = $1", [vectorConversationID, sequence, vectorOrganizationID, hex(sealed)]);
    }
    const fake = await startFakeProxy();
    const service = await startTestService(serviceConfig(fake, { databaseURL: fresh.url, rootKey: vectorRoot }), () => undefined);
    try {
      const key = `wek_${keyID}_${secret}`;
      const assistant = await call<Record<string, unknown>>(service.url, "GET", `/v1/assistants/${vectorAssistantID}`, { key });
      expect([assistant.status, assistant.body.document, assistant.body.modelWithdrawal]).toEqual([
        200,
        {
          name: "dashboard",
          access: "endUser",
          prompt: { template: "You help the user of the {{plan}} plan.", variables: ["plan"] },
          model: "fake-model",
          limits: { tokensPerEndUserPerDay: 100000, concurrentTurnsPerEndUser: 2, imageBytes: 2097152, imagesPerMessage: 5, documentBytes: 10485760, documentsPerMessage: 5 },
          retentionMinutes: 60,
          allowedOrigins: ["https://app.example.com"],
          dictation: false,
          realtimeDictation: false,
          cancelOnDisconnect: false,
          clientTools: [],
        },
        { previousModelID: "retired", movedAt: "2026-11-18T00:00:00.000Z" },
      ]);
      const keys = await call<{ apiKeys: { name: string }[] }>(service.url, "GET", "/v1/api-keys", { key });
      expect(keys.body.apiKeys.map((apiKey) => apiKey.name)).toEqual(["backend"]);
      const organization = await call<{ name: string }>(service.url, "PUT", `/v1/operator/organizations/${vectorOrganizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: 2000 } });
      expect(organization.body.name).toBe("Acme");
      const { token } = await mintSessionToken({ serviceURL: service.url, apiKey: key, assistantID: vectorAssistantID, endUserID: vectorEndUserID });
      const read = await serviceFetch(`${service.url}/v1/assistants/${vectorAssistantID}/conversations/${vectorConversationID}`, { headers: { authorization: `Bearer ${token}` } });
      const record = (await read.json()) as { title: string; entries: Record<string, unknown>[] };
      expect([record.title, record.entries.map(({ createdAt: _createdAt, ...entry }) => entry)]).toEqual([
        "Payment links",
        [
          { sequence: vectorSequence, turnID: vectorTurnID, kind: "endUserMessage", text: "Hi" },
          { sequence: vectorSequence + 1, turnID: vectorTurnID, messageID: vectorMessageID, kind: "endUserMessage", text: "Again" },
          { sequence: vectorSequence + 2, turnID: vectorTurnID, messageID: vectorMessageID, kind: "turnFailed", reason: "modelFailed", partialText: "Half an" },
        ],
      ]);
    } finally {
      await service.close();
      await fake.close();
    }
  });
});
