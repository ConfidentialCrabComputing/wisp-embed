import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createKeyring } from "../../src/rootKey.js";
import { acceptTurn } from "../../src/turnStore.js";
import type { TurnSettings } from "../../src/turnStore.js";
import type { TurnLimits } from "../../src/turnLimits.js";
import { usageScope } from "../../src/usageLedger.js";
import { invoicePNG } from "../helpers/images.js";
import { databaseURL, endUserID, rootKey, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL });
const statements: string[] = [];
const spyingPool = {
  connect: async () => {
    const client = await database.connect();
    if (vi.isMockFunction(client.query)) {
      return client;
    }
    const query = client.query.bind(client);
    vi.spyOn(client, "query").mockImplementation(((...parameters: Parameters<typeof client.query>) => {
      statements.push(String(parameters[0]));
      return query(...parameters);
    }) as typeof client.query);
    return client;
  },
};
const budget = 10 * invoicePNG.length;

beforeEach(async () => {
  stack = await startStack();
  statements.length = 0;
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function scope() {
  return usageScope(createKeyring(rootKey), { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserID });
}

function imageMessage() {
  return { kind: "message" as const, text: "Look", images: [{ mediaType: "image/png" as const, bytes: invoicePNG, width: 10, height: 10 }], documentIDs: [], provisionalTitle: "Look", messageID: randomUUID(), contextualUpdates: [], createsConversation: true };
}

function settings(limits: Partial<TurnLimits>, holdTokens: number, endUserTurns: number): TurnSettings {
  return {
    limits: { tokensPerEndUserPerDay: 1_000_000, concurrentTurnsPerEndUser: 2, attachmentBytesPerDay: budget, ...limits },
    holdSeconds: 60,
    liveTurns: () => ({ endUser: endUserTurns, assistantTurnIDs: [] }),
    admit: () => undefined,
    readsImages: true,
    prepare: () => ({ assembled: undefined, holdTokens }),
    linkRefusal: undefined,
  };
}

function imageInserts(): string[] {
  return statements.filter((statement) => statement.includes("INSERT INTO conversation_images"));
}

async function spendBudget(bytes: number): Promise<void> {
  await database.query("INSERT INTO attachment_usage (organization_id, assistant_id, day, bytes) VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date, $3)", [stack.organization.organizationID, stack.assistant.assistantID, bytes]);
}

describe("the admission of a message with images", () => {
  it("writes no image of a Turn the spent attachment budget refuses", async () => {
    await spendBudget(budget - invoicePNG.length + 1);
    expect(await acceptTurn(spyingPool, scope(), randomUUID(), imageMessage(), settings({}, 50, 0))).toMatchObject({ state: "attachmentBudgetExhausted" });
    expect(imageInserts()).toEqual([]);
  });

  it("writes no image of a Turn the token budget refuses, while the attachment budget is free", async () => {
    expect(await acceptTurn(spyingPool, scope(), randomUUID(), imageMessage(), settings({ tokensPerDay: 100 }, 500, 0))).toEqual({ state: "exceedsAssistantBudget" });
    expect(imageInserts()).toEqual([]);
  });

  it("writes no image of a Turn the End User's concurrency refuses", async () => {
    expect(await acceptTurn(spyingPool, scope(), randomUUID(), imageMessage(), settings({}, 50, 2))).toMatchObject({ state: "limit", scope: "concurrentTurns" });
    expect(imageInserts()).toEqual([]);
  });

  it("writes and charges the images of an admitted Turn", async () => {
    expect(await acceptTurn(spyingPool, scope(), randomUUID(), imageMessage(), settings({}, 50, 0))).toMatchObject({ state: "accepted" });
    expect(imageInserts()).toHaveLength(1);
    const { rows } = await database.query<{ bytes: string }>("SELECT bytes::text FROM attachment_usage WHERE assistant_id = $1", [stack.assistant.assistantID]);
    expect(rows).toEqual([{ bytes: String(invoicePNG.length) }]);
  });
});
