import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { organizationRequestPath } from "@usewisp/embed-protocol/onboarding";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call } from "../helpers/api.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { signedRequestLimits } from "../helpers/keyApproval.js";
import { requestedValues, requestKeys, signedOrganizationRequest } from "../helpers/onboarding.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const isolated = isolatedDatabase("wisp_embed_organization_request_gate");
let database: pg.Pool;
let stack: Stack;

beforeAll(async () => {
  await isolated.create();
  database = new pg.Pool({ connectionString: isolated.url, max: 1 });
  stack = await startStack({ databaseURL: isolated.url, channelLimits: signedRequestLimits, organizationRequestAttempts: { perSecond: 0.001, burst: 2, maxPendingQuotes: 2 } });
});

afterAll(async () => {
  await stack.close();
  await database.end();
  await isolated.drop();
});

async function pendingCount(): Promise<number> {
  const { rows } = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM organizations WHERE approved_at IS NULL");
  return rows[0]?.count ?? 0;
}

describe("the attempt gate on Organization requests", () => {
  it("lets badly signed requests spend no token, and refuses signed requests past the burst before the database", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const keys = requestKeys();
      const forged = signedOrganizationRequest(generateEnrollmentKeyPair().privateKey, requestedValues(keys));
      expect((await call(stack.service.url, "POST", organizationRequestPath, { body: forged })).status).toBe(401);
    }
    const statuses = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const keys = requestKeys();
      statuses.push((await call(stack.service.url, "POST", organizationRequestPath, { body: signedOrganizationRequest(keys.enrollment.privateKey, requestedValues(keys)) })).status);
    }
    expect(statuses).toEqual([201, 201, 429, 429]);
    expect(await pendingCount()).toBe(2);
  });
});
