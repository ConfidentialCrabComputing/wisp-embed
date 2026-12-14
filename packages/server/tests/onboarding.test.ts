import { createHash, createPublicKey, verify } from "node:crypto";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  consoleLinkMessage,
  consoleLinkRequestSchema,
  fingerprintOf,
  memberDecisionMessage,
  memberDecisionRequestSchema,
  organizationRequestMessage,
  organizationRequestSchema,
} from "@usewisp/embed-protocol/onboarding";
import { describe, expect, it, vi } from "vitest";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";
import { generateEnrollmentKeyPair } from "../src/enrollment.js";
import {
  decideMember,
  fingerprintOfPublicKey,
  generateAPIKeySecret,
  linkConsole,
  requestOrganization,
} from "../src/onboarding.js";
import { KeyApprovalFailed } from "../src/signedRequests.js";

const serviceURL = "http://127.0.0.1:8787";
const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const keyID = "k".repeat(22);

function answering(status: number, body?: unknown) {
  return vi.fn<typeof fetch>(async () => {
    if (body === undefined) {
      return new Response(null, { status });
    }
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
}

function sentBody(inner: ReturnType<typeof answering>): unknown {
  const [, init] = inner.mock.calls[0] ?? [];
  return JSON.parse(String(init?.body));
}

function sentPath(inner: ReturnType<typeof answering>): string {
  const [url] = inner.mock.calls[0] ?? [];
  return new URL(String(url)).pathname;
}

function verifies(
  message: Uint8Array,
  publicKey: string,
  signature: string,
): boolean {
  return verify(
    null,
    message,
    createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: publicKey },
      format: "jwk",
    }),
    Buffer.from(signature, "base64url"),
  );
}

function values() {
  const enrollment = generateEnrollmentKeyPair();
  const recovery = generateEnrollmentKeyPair();
  return {
    enrollment,
    request: {
      name: "Acme",
      enrollmentPrivateKey: enrollment.privateKey,
      enrollmentPublicKey: enrollment.publicKey,
      recoveryPublicKey: recovery.publicKey,
      apiKeySecret: generateAPIKeySecret(),
    },
  };
}

describe("the Organization request", () => {
  it("is signed by the new enrollment key over the name, both public keys and the secret", async () => {
    const { enrollment, request } = values();
    const inner = answering(201, { organizationID, keyID });
    const requested = await requestOrganization(
      { serviceURL, verification: "off", fetch: sealedFetch(inner) },
      request,
    );
    expect(requested).toEqual({
      organizationID,
      keyID,
      apiKey: `wek_${keyID}_${request.apiKeySecret}`,
    });
    expect(sentPath(inner)).toBe("/v1/organization-requests");
    const sent = organizationRequestSchema.parse(sentBody(inner));
    expect(sent).toMatchObject({
      name: "Acme",
      enrollmentPublicKey: enrollment.publicKey,
      recoveryPublicKey: request.recoveryPublicKey,
      apiKeySecret: request.apiKeySecret,
    });
    const requestID = fromB64u(sent.requestID) ?? new Uint8Array(0);
    expect(
      verifies(
        organizationRequestMessage(requestID, sent.timestamp, sent),
        enrollment.publicKey,
        sent.signature,
      ),
    ).toBe(true);
    expect(
      verifies(
        organizationRequestMessage(requestID, sent.timestamp, {
          ...sent,
          apiKeySecret: generateAPIKeySecret(),
        }),
        enrollment.publicKey,
        sent.signature,
      ),
    ).toBe(false);
  });

  it("accepts the 200 of a retry that the service recognized", async () => {
    const { request } = values();
    const requested = await requestOrganization(
      {
        serviceURL,
        verification: "off",
        fetch: sealedFetch(answering(200, { organizationID, keyID })),
      },
      request,
    );
    expect(requested.organizationID).toBe(organizationID);
  });

  it("reports a refusal with its error code", async () => {
    const { request } = values();
    const failed = await requestOrganization(
      {
        serviceURL,
        verification: "off",
        fetch: sealedFetch(answering(409, { error: "enrollmentKeyInUse" })),
      },
      request,
    ).catch((error: unknown) => error);
    expect((failed as KeyApprovalFailed).failure).toEqual({
      failure: "refused",
      httpStatus: 409,
      error: "enrollmentKeyInUse",
    });
  });
});

describe("the Console link and the Member decisions", () => {
  it("sign the Clerk Organization and the first Member with the enrollment key", async () => {
    const pair = generateEnrollmentKeyPair();
    const inner = answering(204);
    const link = {
      clerkOrganizationID: "org_acme",
      memberUserID: "user_alice",
    };
    await linkConsole(
      {
        serviceURL,
        organizationID,
        privateKey: pair.privateKey,
        verification: "off",
        fetch: sealedFetch(inner),
      },
      link,
    );
    expect(sentPath(inner)).toBe("/v1/console-links");
    const sent = consoleLinkRequestSchema.options[0].parse(sentBody(inner));
    const requestID = fromB64u(sent.requestID) ?? new Uint8Array(0);
    expect(
      verifies(
        consoleLinkMessage(organizationID, requestID, sent.timestamp, link),
        pair.publicKey,
        sent.signature,
      ),
    ).toBe(true);
    expect(
      verifies(
        consoleLinkMessage(organizationID, requestID, sent.timestamp, {
          ...link,
          memberUserID: "user_wisp",
        }),
        pair.publicKey,
        sent.signature,
      ),
    ).toBe(false);
  });

  it("sign each Member decision with the decision itself", async () => {
    const pair = generateEnrollmentKeyPair();
    const inner = answering(204);
    await decideMember(
      {
        serviceURL,
        organizationID,
        privateKey: pair.privateKey,
        verification: "off",
        fetch: sealedFetch(inner),
      },
      { memberUserID: "user_bob", decision: "remove" },
    );
    expect(sentPath(inner)).toBe("/v1/member-decisions");
    const sent = memberDecisionRequestSchema.options[0].parse(sentBody(inner));
    const requestID = fromB64u(sent.requestID) ?? new Uint8Array(0);
    expect(
      verifies(
        memberDecisionMessage(organizationID, requestID, sent.timestamp, sent),
        pair.publicKey,
        sent.signature,
      ),
    ).toBe(true);
    expect(
      verifies(
        memberDecisionMessage(organizationID, requestID, sent.timestamp, {
          ...sent,
          decision: "approve",
        }),
        pair.publicKey,
        sent.signature,
      ),
    ).toBe(false);
  });
});

describe("the fingerprint", () => {
  it("is the first 16 bytes of the SHA-256 of the raw public key, in eight groups", () => {
    const pair = generateEnrollmentKeyPair();
    const digest = createHash("sha256")
      .update(Buffer.from(pair.publicKey, "base64url"))
      .digest();
    expect(fingerprintOfPublicKey(pair.publicKey)).toBe(
      fingerprintOf(Uint8Array.from(digest)),
    );
    expect(fingerprintOfPublicKey(pair.publicKey)).toMatch(
      /^([0-9a-f]{4}-){7}[0-9a-f]{4}$/,
    );
  });

  it("gives a 32-byte secret in base64url", () => {
    expect(fromB64u(generateAPIKeySecret())?.length).toBe(32);
  });
});
