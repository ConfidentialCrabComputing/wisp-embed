import { randomBytes } from "node:crypto";
import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authenticateMember,
  verifyConsoleToken,
  createMemberAuthSettings,
  organizationBinding,
} from "../src/memberTokens.js";
import type { Queryable } from "../src/database.js";
import {
  consoleOrigin,
  memberAuthConfig,
  memberIssuer,
  startMemberIssuer,
} from "./helpers/memberTokens.js";
import type { MemberIssuer } from "./helpers/memberTokens.js";

const organizationID = "3e3b98a8-a48c-4c7e-93d4-034e8cdca3dc";
const clerkOrganizationID = "org_Linked";
const bindingKey = randomBytes(32);
let issuer: MemberIssuer;

beforeAll(async () => {
  issuer = await startMemberIssuer();
});

afterAll(async () => {
  await issuer.close();
});

function database(
  binding = organizationBinding(
    bindingKey,
    memberIssuer,
    clerkOrganizationID,
    organizationID,
  ),
  state: { approved: boolean; memberApproved: boolean } = { approved: true, memberApproved: true },
): Queryable {
  return {
    query: async (text: string) => {
      let rows: object[] = [{ organization_id: organizationID, clerk_binding: binding, approved: state.approved }];
      if (text.includes("approved_members") && !state.memberApproved) {
        rows = [];
      }
      return { rows, command: "SELECT", rowCount: rows.length, oid: 0, fields: [] };
    },
  } as unknown as Queryable;
}

function settings() {
  return createMemberAuthSettings(memberAuthConfig(issuer.jwksURL), bindingKey);
}

describe("organizationBinding", () => {
  it("binds the issuer, Clerk Organization and internal Organization in order", () => {
    const key = randomBytes(32);
    const binding = organizationBinding(
      key,
      "https://clerk.example",
      "org_A",
      "3e3b98a8-a48c-4c7e-93d4-034e8cdca3dc",
    );
    expect(binding).toHaveLength(32);
    expect(
      organizationBinding(
        key,
        "https://clerk.example",
        "org_A",
        "3e3b98a8-a48c-4c7e-93d4-034e8cdca3dc",
      ),
    ).toEqual(binding);
    expect(
      organizationBinding(
        key,
        "https://clerk.example",
        "org_B",
        "3e3b98a8-a48c-4c7e-93d4-034e8cdca3dc",
      ),
    ).not.toEqual(binding);
  });
});

describe("authenticateMember", () => {
  it("verifies the dedicated JWT and an authenticated Clerk Organization binding", async () => {
    await expect(
      authenticateMember(
        database(),
        settings(),
        await issuer.sign(),
        consoleOrigin,
      ),
    ).resolves.toEqual({
      credential: "member",
      organizationID,
      assistantIDs: null,
      userID: "user_member",
    });
    await expect(
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({ o: undefined, org_id: clerkOrganizationID }),
        consoleOrigin,
      ),
    ).resolves.toMatchObject({ organizationID });
  });

  it("never admits the Operators' Clerk Organization as a Member, even when a row names it", async () => {
    const operators = createMemberAuthSettings({ ...memberAuthConfig(issuer.jwksURL), operatorOrganizationID: clerkOrganizationID }, bindingKey);
    await expect(authenticateMember(database(), operators, await issuer.sign(), consoleOrigin)).resolves.toBeUndefined();
    await expect(verifyConsoleToken(operators, await issuer.sign({}, { subject: "user_operator" }), consoleOrigin)).resolves.toEqual({ clerkOrganizationID, userID: "user_operator" });
  });

  it("refuses a pending Organization, then a Member the enrollment key did not approve", async () => {
    const pending = database(undefined, { approved: false, memberApproved: true });
    await expect(authenticateMember(pending, settings(), await issuer.sign(), consoleOrigin)).resolves.toBe("organizationPendingApproval");
    const unapproved = database(undefined, { approved: true, memberApproved: false });
    await expect(authenticateMember(unapproved, settings(), await issuer.sign(), consoleOrigin)).resolves.toBe("memberPendingApproval");
  });

  it("accepts the null actor Clerk's template writes for ordinary sessions", async () => {
    await expect(authenticateMember(database(), settings(), await issuer.sign({ act: null }), consoleOrigin)).resolves.toMatchObject({ organizationID });
  });

  it("is disabled without settings and refuses an absent outer origin", async () => {
    await expect(
      authenticateMember(
        database(),
        undefined,
        await issuer.sign(),
        consoleOrigin,
      ),
    ).resolves.toBeUndefined();
    await expect(
      authenticateMember(
        database(),
        settings(),
        await issuer.sign(),
        undefined,
      ),
    ).resolves.toBeUndefined();
  });

  it("refuses absent expiry, impersonation, foreign origins and a tampered binding", async () => {
    const refused = [
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({}, { expiresIn: null }),
        consoleOrigin,
      ),
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({ act: { sub: "user_admin" } }),
        consoleOrigin,
      ),
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({ azp: "https://evil.example" }),
        consoleOrigin,
      ),
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({ azp: undefined }),
        consoleOrigin,
      ),
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({ act: "" }),
        consoleOrigin,
      ),
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({ act: {} }),
        consoleOrigin,
      ),
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({ o: undefined }),
        consoleOrigin,
      ),
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({ o: { id: "not-a-clerk-id" } }),
        consoleOrigin,
      ),
      authenticateMember(
        database(),
        settings(),
        await issuer.sign({}, { subject: "" }),
        consoleOrigin,
      ),
      authenticateMember(
        database(),
        settings(),
        await issuer.sign(),
        "https://evil.example",
      ),
    ];
    for (const outcome of refused) {
      await expect(outcome).resolves.toBeUndefined();
    }
    for (const binding of [Buffer.alloc(32), Buffer.alloc(8)]) {
      await expect(authenticateMember(database(binding), settings(), await issuer.sign(), consoleOrigin)).resolves.toBe("clerkOrganizationNotLinked");
    }
  });

  it("refuses a token without iat or issued more than five minutes ago, whatever its expiry", async () => {
    const stale = Math.floor(Date.now() / 1000) - 10 * 60;
    await expect(authenticateMember(database(), settings(), await issuer.sign({}, { issuedAt: null }), consoleOrigin)).resolves.toBeUndefined();
    await expect(authenticateMember(database(), settings(), await issuer.sign({}, { issuedAt: stale, expiresIn: "1d" }), consoleOrigin)).resolves.toBeUndefined();
  });

  it("refuses a valid token of an unlinked Clerk Organization as not linked", async () => {
    const empty = {
      query: async () => ({
        rows: [],
        command: "SELECT",
        rowCount: 0,
        oid: 0,
        fields: [],
      }),
    } as unknown as Queryable;
    await expect(
      authenticateMember(empty, settings(), await issuer.sign(), consoleOrigin),
    ).resolves.toBe("clerkOrganizationNotLinked");
  });

  it("refuses a symmetric algorithm even with a valid shape", async () => {
    const forged = await new SignJWT({
      o: { id: clerkOrganizationID },
      azp: consoleOrigin,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(memberIssuer)
      .setAudience("wisp-embed-console")
      .setSubject("user_member")
      .setExpirationTime("5m")
      .sign(randomBytes(32));
    await expect(
      authenticateMember(database(), settings(), forged, consoleOrigin),
    ).resolves.toBeUndefined();
  });

  it("reports an unreachable JWKS as unavailable rather than unauthenticated", async () => {
    issuer.setMode("drop");
    try {
      const outage = createMemberAuthSettings(
        memberAuthConfig(issuer.jwksURL),
        bindingKey,
      );
      await expect(
        authenticateMember(
          database(),
          outage,
          await issuer.sign(),
          consoleOrigin,
        ),
      ).resolves.toBe("unavailable");
    } finally {
      issuer.setMode("keys");
    }
  });

  it("reports a JWKS answering an error status as unavailable", async () => {
    issuer.setMode("error");
    try {
      const outage = createMemberAuthSettings(memberAuthConfig(issuer.jwksURL), bindingKey);
      await expect(authenticateMember(database(), outage, await issuer.sign(), consoleOrigin)).resolves.toBe("unavailable");
    } finally {
      issuer.setMode("keys");
    }
  });

  it("lets a database failure surface instead of answering unauthenticated", async () => {
    const failing = { query: async () => Promise.reject(new Error("connection terminated")) } as unknown as Queryable;
    await expect(authenticateMember(failing, settings(), await issuer.sign(), consoleOrigin)).rejects.toThrow("connection terminated");
  });

  it("reuses fetched keys across requests", async () => {
    const shared = settings();
    const before = issuer.jwksRequests();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await authenticateMember(
        database(),
        shared,
        await issuer.sign(),
        consoleOrigin,
      );
      await authenticateMember(
        database(),
        shared,
        await issuer.sign({}, { foreignKey: true }),
        consoleOrigin,
      );
    }
    expect(issuer.jwksRequests() - before).toBe(1);
  });
});
