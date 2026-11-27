import { randomBytes } from "node:crypto";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestAssistant,
  createTestKey,
  createTestOrganization,
  operatorToken,
  testDocument,
} from "../helpers/api.js";
import type {
  CreatedKey,
  TestAssistant,
  TestOrganization,
} from "../helpers/api.js";
import { exchange, openChannel } from "../helpers/fakeEnclave.js";
import {
  consoleOrigin,
  memberAuthConfig,
  startMemberIssuer,
} from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { clientTools } from "../helpers/tools.js";
import {
  databaseURL,
  endUserID,
  modelRequests,
  startStack,
} from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
const run = randomBytes(6).toString("hex");
const clerk = (name: string) => `org_${name}${run}`;
const clerkOrganizationID = clerk("Linked");
const otherClerkOrganizationID = clerk("Other");
let issuer: MemberIssuer;
let stack: Stack;
let other: { organization: TestOrganization; assistant: TestAssistant };

beforeAll(async () => {
  issuer = await startMemberIssuer(clerkOrganizationID);
  stack = await startStack({ memberAuth: memberAuthConfig(issuer.jwksURL) });
  const linked = await call(
    stack.service.url,
    "PUT",
    `/v1/operator/organizations/${stack.organization.organizationID}/clerk-organization`,
    {
      operator: operatorToken,
      body: { clerkOrganizationID },
    },
  );
  expect(linked.status).toBe(204);
  const organization = await createTestOrganization(
    stack.service.url,
    "Other",
    otherClerkOrganizationID,
  );
  other = {
    organization,
    assistant: await createTestAssistant(
      stack.service.url,
      organization.apiKey.key,
    ),
  };
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
});

async function asMember(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
) {
  return call(stack.service.url, method, path, {
    key: token ?? (await issuer.sign({ o: { id: clerkOrganizationID } })),
    origin: consoleOrigin,
    body,
  });
}

async function lastUsed(keyID: string): Promise<Date | null> {
  const { rows } = await database.query<{ last_used_at: Date | null }>(
    "SELECT last_used_at FROM api_keys WHERE key_id = $1",
    [keyID],
  );
  return rows[0]?.last_used_at ?? null;
}

describe("Member credentials", () => {
  it("manage Assistants, models, usage, the Knowledge Base and key listing without recording API-key use", async () => {
    const before = await lastUsed(stack.organization.apiKey.keyID);
    expect((await asMember("GET", "/v1/assistants")).status).toBe(200);
    const created = await asMember(
      "POST",
      "/v1/assistants",
      testDocument({ name: "member-made" }),
    );
    expect(created.status).toBe(201);
    const assistantID = String(created.body.assistantID);
    expect(
      (await asMember("GET", `/v1/assistants/${assistantID}`)).status,
    ).toBe(200);
    expect(
      (
        await asMember(
          "PUT",
          `/v1/assistants/${assistantID}`,
          testDocument({ name: "member-edited" }),
        )
      ).body,
    ).toMatchObject({ document: { name: "member-edited" } });
    expect((await asMember("GET", "/v1/models")).status).toBe(200);
    expect((await asMember("GET", "/v1/usage")).status).toBe(200);
    expect(
      (await asMember("GET", `/v1/assistants/${assistantID}/knowledge-base`))
        .status,
    ).toBe(200);
    const listed = await asMember("GET", "/v1/api-keys");
    expect(listed.status).toBe(200);
    expect(await lastUsed(stack.organization.apiKey.keyID)).toEqual(
      before,
    );
  });

  it("revoke keys but never the last full-access key", async () => {
    const spare: CreatedKey = await createTestKey(
      stack.service.url,
      stack.key,
      { name: "spare" },
    );
    expect(
      (await asMember("DELETE", `/v1/api-keys/${spare.keyID}`)).status,
    ).toBe(204);
    expect(
      (
        await asMember(
          "DELETE",
          `/v1/api-keys/${stack.organization.apiKey.keyID}`,
        )
      ).body,
    ).toEqual({ error: "lastFullAccessKey" });
  });

  it("are refused on Session Token minting, key creation and backend Conversation routes, which accept an API key", async () => {
    const assistantID = stack.assistant.assistantID;
    const protectedRoutes: [string, string, unknown, number][] = [
      [
        "POST",
        `/v1/assistants/${assistantID}/session-tokens`,
        { endUserID },
        201,
      ],
      ["POST", "/v1/api-keys", { name: "member-made" }, 201],
      [
        "POST",
        `/v1/assistants/${assistantID}/end-user-conversations/search`,
        { endUserID },
        200,
      ],
      [
        "POST",
        `/v1/assistants/${assistantID}/end-user-conversations/delete`,
        { endUserID },
        200,
      ],
    ];
    for (const [method, path, body, accepted] of protectedRoutes) {
      expect(await asMember(method, path, body)).toMatchObject({
        status: 403,
        body: { error: "forbidden" },
      });
      expect(
        (await call(stack.service.url, method, path, { key: stack.key, body }))
          .status,
      ).toBe(accepted);
    }
  });

  it("see only their own Organization", async () => {
    const listed = await asMember("GET", "/v1/assistants");
    expect(JSON.stringify(listed.body)).not.toContain(
      other.assistant.assistantID,
    );
    expect(
      await asMember("GET", `/v1/assistants/${other.assistant.assistantID}`),
    ).toMatchObject({ status: 404, body: { error: "assistantNotFound" } });
    expect(
      (
        await asMember(
          "PUT",
          `/v1/assistants/${other.assistant.assistantID}`,
          testDocument(),
        )
      ).status,
    ).toBe(404);
    const otherMember = await issuer.sign({
      o: { id: otherClerkOrganizationID },
    });
    expect(
      JSON.stringify(
        (await asMember("GET", "/v1/assistants", undefined, otherMember)).body,
      ),
    ).toContain(other.assistant.assistantID);
  });

  it("change the prompt, Client Tools and model used by the next Turn", async () => {
    const document = testDocument({
      prompt: {
        template: "Member-Prompt-Marker for {{plan}}.",
        variables: ["plan"],
      },
      clientTools,
      model: "fake-other",
    });
    expect(
      (
        await asMember(
          "PUT",
          `/v1/assistants/${stack.assistant.assistantID}`,
          document,
        )
      ).status,
    ).toBe(200);
    const sent = modelRequests(stack.fake).length;
    expect(await stack.conversation.sendMessage("Hi")).toMatchObject({
      status: "completed",
    });
    const request = JSON.parse(
      modelRequests(stack.fake)[sent]?.body ?? "{}",
    ) as {
      model: string;
      messages: { content: unknown }[];
      tools?: { function: { name: string } }[];
    };
    expect(JSON.stringify(request.messages)).toContain(
      "Member-Prompt-Marker for {{plan}}.",
    );
    expect(request.tools?.map((tool) => tool.function.name)).toEqual(
      clientTools.map((tool) => tool.name),
    );
    expect(request.model).toContain("other");
  });

  it("are refused for every invalid token, origin and binding with one response shape", async () => {
    const refusals = [
      await asMember(
        "GET",
        "/v1/assistants",
        undefined,
        await issuer.sign({}, { foreignKey: true }),
      ),
      await asMember(
        "GET",
        "/v1/assistants",
        undefined,
        await issuer.sign({}, { issuer: "https://clerk.evil.example" }),
      ),
      await asMember(
        "GET",
        "/v1/assistants",
        undefined,
        await issuer.sign({}, { audience: "wisp-proxy" }),
      ),
      await asMember(
        "GET",
        "/v1/assistants",
        undefined,
        await issuer.sign({}, { expiresIn: "-1m" }),
      ),
      await asMember(
        "GET",
        "/v1/assistants",
        undefined,
        await issuer.sign({ o: undefined }),
      ),
      await asMember(
        "GET",
        "/v1/assistants",
        undefined,
        await issuer.sign({ o: { id: clerk("Unlinked") } }),
      ),
      await asMember(
        "GET",
        "/v1/assistants",
        undefined,
        await issuer.sign({ azp: "https://evil.example" }),
      ),
      await asMember(
        "GET",
        "/v1/assistants",
        undefined,
        await issuer.sign({ act: { sub: "user_admin" } }),
      ),
      await call(stack.service.url, "GET", "/v1/assistants", {
        key: await issuer.sign(),
      }),
      await call(stack.service.url, "GET", "/v1/assistants", {
        key: await issuer.sign(),
        origin: "https://evil.example",
      }),
    ];
    for (const refusal of refusals) {
      expect(refusal).toMatchObject({
        status: 401,
        body: { error: "unauthenticated" },
      });
    }
  });

  it("ignore a forged inner origin and use the outer one", async () => {
    const channel = await openChannel(stack.service.url);
    const head = {
      method: "GET",
      path: "/v1/assistants",
      headers: {
        authorization: `Bearer ${await issuer.sign()}`,
        origin: consoleOrigin,
      },
    };
    expect(
      (
        await exchange(channel, 1, head, undefined, {
          origin: "https://evil.example",
        })
      ).head.status,
    ).toBe(401);
    const accepted = await exchange(channel, 2, head, undefined, {
      origin: consoleOrigin,
    });
    expect(accepted.head.status).toBe(200);
  });

  it("are refused after the stored binding is tampered with, including a swap between Organizations", async () => {
    const { rows } = await database.query<{ clerk_binding: Buffer }>(
      "SELECT clerk_binding FROM organizations WHERE organization_id = $1",
      [stack.organization.organizationID],
    );
    const original = rows[0]?.clerk_binding;
    try {
      await database.query(
        "UPDATE organizations SET clerk_binding = $2 WHERE organization_id = $1",
        [stack.organization.organizationID, Buffer.alloc(32)],
      );
      expect((await asMember("GET", "/v1/assistants")).status).toBe(401);
      await database.query(
        "UPDATE organizations SET clerk_organization_id = NULL, clerk_binding = NULL WHERE organization_id = $1",
        [other.organization.organizationID],
      );
      await database.query(
        "UPDATE organizations SET clerk_organization_id = $2, clerk_binding = $3 WHERE organization_id = $1",
        [other.organization.organizationID, otherClerkOrganizationID, original],
      );
      expect(
        (
          await asMember(
            "GET",
            "/v1/assistants",
            undefined,
            await issuer.sign({ o: { id: otherClerkOrganizationID } }),
          )
        ).status,
      ).toBe(401);
    } finally {
      await database.query(
        "UPDATE organizations SET clerk_binding = $2 WHERE organization_id = $1",
        [stack.organization.organizationID, original],
      );
    }
    expect((await asMember("GET", "/v1/assistants")).status).toBe(200);
  });

  it("keep tokens and Member identifiers out of the logs", async () => {
    stack.logs.length = 0;
    const token = await issuer.sign({}, { subject: "user_LogMarker" });
    await asMember("GET", "/v1/assistants", undefined, token);
    await asMember("POST", "/v1/api-keys", { name: "x" }, token);
    const logged = JSON.stringify(stack.logs);
    expect(logged).not.toBe("[]");
    for (const secret of [token, "user_LogMarker", clerkOrganizationID]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("Clerk Organization linkage", () => {
  it("refuses a Clerk Organization already linked, at creation and on relinking", async () => {
    const duplicate = await call(
      stack.service.url,
      "POST",
      "/v1/operator/organizations",
      {
        operator: operatorToken,
        body: {
          name: "Duplicate",
          monthlyTokenLimit: 1,
          enrollmentPublicKey: generateEnrollmentKeyPair().publicKey,
          clerkOrganizationID,
        },
      },
    );
    expect(duplicate).toMatchObject({
      status: 409,
      body: { error: "clerkOrganizationAlreadyLinked" },
    });
    const relinked = await call(
      stack.service.url,
      "PUT",
      `/v1/operator/organizations/${other.organization.organizationID}/clerk-organization`,
      {
        operator: operatorToken,
        body: { clerkOrganizationID },
      },
    );
    expect(relinked).toMatchObject({
      status: 409,
      body: { error: "clerkOrganizationAlreadyLinked" },
    });
  });

  it("validates the Clerk Organization id and the internal Organization, and needs the operator", async () => {
    const path = `/v1/operator/organizations/${other.organization.organizationID}/clerk-organization`;
    expect(
      (
        await call(stack.service.url, "PUT", path, {
          operator: operatorToken,
          body: { clerkOrganizationID: "acme" },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(stack.service.url, "PUT", path, {
          body: { clerkOrganizationID: clerk("New") },
        })
      ).status,
    ).toBe(401);
    expect(
      await asMember("PUT", path, { clerkOrganizationID: clerk("New") }),
    ).toMatchObject({ status: 401 });
    const missing = await call(
      stack.service.url,
      "PUT",
      "/v1/operator/organizations/2b0b8f8e-6f0c-4a5b-9d3c-1d2e3f4a5b6c/clerk-organization",
      {
        operator: operatorToken,
        body: { clerkOrganizationID: clerk("New") },
      },
    );
    expect(missing).toMatchObject({
      status: 404,
      body: { error: "organizationNotFound" },
    });
    expect(
      (
        await call(
          stack.service.url,
          "PUT",
          "/v1/operator/organizations/not-a-uuid/clerk-organization",
          {
            operator: operatorToken,
            body: { clerkOrganizationID: clerk("New") },
          },
        )
      ).status,
    ).toBe(404);
  });

  it("relinks an Organization to a new Clerk Organization without returning a secret", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Relinked",
    );
    const path = `/v1/operator/organizations/${organization.organizationID}/clerk-organization`;
    const relinked = await call(stack.service.url, "PUT", path, {
      operator: operatorToken,
      body: { clerkOrganizationID: clerk("First") },
    });
    expect(relinked).toMatchObject({ status: 204 });
    expect(relinked.body).toBeUndefined();
    await call(stack.service.url, "PUT", path, {
      operator: operatorToken,
      body: { clerkOrganizationID: clerk("Second") },
    });
    expect(
      (
        await asMember(
          "GET",
          "/v1/assistants",
          undefined,
          await issuer.sign({ o: { id: clerk("First") } }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await asMember(
          "GET",
          "/v1/assistants",
          undefined,
          await issuer.sign({ o: { id: clerk("Second") } }),
        )
      ).status,
    ).toBe(200);
  });
});

describe("Member authentication outages and disabled configuration", () => {
  it("answers 503 memberAuthUnavailable when the JWKS cannot be fetched", async () => {
    const down = await startMemberIssuer();
    down.setMode("drop");
    const outage = await startStack({
      memberAuth: memberAuthConfig(down.jwksURL),
    });
    try {
      const response = await call(outage.service.url, "GET", "/v1/assistants", {
        key: await down.sign(),
        origin: consoleOrigin,
      });
      expect(response).toMatchObject({
        status: 503,
        body: { error: "memberAuthUnavailable" },
      });
      expect(
        (
          await call(outage.service.url, "GET", "/v1/assistants", {
            key: outage.key,
          })
        ).status,
      ).toBe(200);
    } finally {
      await outage.close();
      await down.close();
    }
  });

  it("refuses Member tokens and Clerk linkage while Member authentication is not configured", async () => {
    const disabled = await startStack({ memberAuth: undefined });
    try {
      expect(
        (
          await call(disabled.service.url, "GET", "/v1/assistants", {
            key: await issuer.sign(),
            origin: consoleOrigin,
          })
        ).status,
      ).toBe(401);
      const linked = await call(
        disabled.service.url,
        "PUT",
        `/v1/operator/organizations/${disabled.organization.organizationID}/clerk-organization`,
        {
          operator: operatorToken,
          body: { clerkOrganizationID: clerk("Disabled") },
        },
      );
      expect(linked).toMatchObject({
        status: 409,
        body: { error: "memberAuthDisabled" },
      });
      const created = await call(
        disabled.service.url,
        "POST",
        "/v1/operator/organizations",
        {
          operator: operatorToken,
          body: {
            name: "Disabled",
            monthlyTokenLimit: 1,
            enrollmentPublicKey: generateEnrollmentKeyPair().publicKey,
            clerkOrganizationID: clerk("Disabled"),
          },
        },
      );
      expect(created).toMatchObject({
        status: 409,
        body: { error: "memberAuthDisabled" },
      });
    } finally {
      await disabled.close();
    }
  });
});
