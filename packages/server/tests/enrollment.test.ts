import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import { enrollmentMessage, enrollmentRequestSchema } from "@usewisp/embed-protocol/enrollment";
import { describe, expect, it, vi } from "vitest";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";
import { enroll, EnrollmentFailed, generateEnrollmentKeyPair } from "../src/enrollment.js";

const serviceURL = "http://127.0.0.1:8787";
const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const apiKey = {
  keyID: "k".repeat(22),
  name: "enrollment x",
  assistantIDs: null,
  createdAt: "2026-11-24T00:00:00.000Z",
  lastUsedAt: null,
  key: `wek_${"k".repeat(22)}_${"s".repeat(43)}`,
};

function answering(status: number, body: unknown) {
  return vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
}

function publicKeyOf(publicKey: string) {
  return createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: publicKey },
    format: "jwk",
  });
}

describe("the enrollment helpers", () => {
  it("generate a 32-byte public key and a PKCS#8 private key", () => {
    const pair = generateEnrollmentKeyPair();
    expect(fromB64u(pair.publicKey)?.length).toBe(32);
    expect(pair.privateKey).toContain("BEGIN PRIVATE KEY");
    expect(generateEnrollmentKeyPair().publicKey).not.toBe(pair.publicKey);
  });

  it("send a signed request through the channel with no credential and return the key for the expected Organization", async () => {
    const pair = generateEnrollmentKeyPair();
    const inner = answering(201, { organizationID, apiKey });
    const outer = vi.fn<typeof fetch>(sealedFetch(inner));
    const before = Math.floor(Date.now() / 1000);
    const enrolled = await enroll({
      serviceURL,
      organizationID,
      privateKey: pair.privateKey,
      name: "backend",
      verification: "off",
      fetch: outer,
    });
    const [url, init] = inner.mock.calls[0] ?? [];
    expect([url, init?.method, init?.headers]).toEqual(["https://embed.example/v1/enrollments", "POST", { "content-type": "application/json" }]);
    const sent = enrollmentRequestSchema.parse(JSON.parse(String(init?.body)));
    expect(sent).toMatchObject({
      organizationID,
      requestID: enrolled.requestID,
      name: "backend",
    });
    expect(Math.abs(sent.timestamp - before)).toBeLessThanOrEqual(1);
    const message = enrollmentMessage(organizationID, fromB64u(sent.requestID) ?? new Uint8Array(0), sent.timestamp, "backend");
    expect(verify(null, message, publicKeyOf(pair.publicKey), Buffer.from(sent.signature, "base64url"))).toBe(true);
    expect(verify(null, message, publicKeyOf(generateEnrollmentKeyPair().publicKey), Buffer.from(sent.signature, "base64url"))).toBe(false);
    expect(enrolled).toEqual({
      organizationID,
      apiKey,
      requestID: sent.requestID,
    });
    for (const [, outerInit] of outer.mock.calls) {
      expect(JSON.stringify(outerInit?.headers)).not.toContain("authorization");
    }
  });

  it("sign an empty name when none is given and use a fresh request ID each time", async () => {
    const pair = generateEnrollmentKeyPair();
    const inner = answering(201, { organizationID, apiKey });
    const first = await enroll({
      serviceURL,
      organizationID,
      privateKey: pair.privateKey,
      verification: "off",
      fetch: sealedFetch(inner),
    });
    const second = await enroll({
      serviceURL,
      organizationID,
      privateKey: pair.privateKey,
      verification: "off",
      fetch: sealedFetch(inner),
    });
    expect(first.requestID).not.toBe(second.requestID);
    const sent = enrollmentRequestSchema.parse(JSON.parse(String(inner.mock.calls[0]?.[1]?.body)));
    expect(sent.name).toBeUndefined();
    const message = enrollmentMessage(organizationID, fromB64u(sent.requestID) ?? new Uint8Array(0), sent.timestamp, "");
    expect(verify(null, message, publicKeyOf(pair.publicKey), Buffer.from(sent.signature, "base64url"))).toBe(true);
  });

  it("refuse a key answered for another Organization, and name each failure with the request ID", async () => {
    const { privateKey } = generateEnrollmentKeyPair();
    const attempt = (inner: typeof fetch) =>
      enroll({
        serviceURL,
        organizationID,
        privateKey,
        verification: "off",
        fetch: sealedFetch(inner),
      });
    const other = "11111111-1111-4111-8111-111111111111";
    await expect(attempt(answering(201, { organizationID: other, apiKey }))).rejects.toMatchObject({
      name: "EnrollmentFailed",
      failure: { failure: "wrongOrganization" },
      requestID: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    await expect(attempt(answering(401, { error: "unauthenticated" }))).rejects.toMatchObject({
      message: "Enrollment failed with HTTP 401",
      failure: { failure: "refused", httpStatus: 401 },
    });
    await expect(attempt(answering(409, { error: "enrollmentReplayed" }))).rejects.toMatchObject({ failure: { failure: "replayed" } });
    await expect(
      attempt(
        answering(201, {
          organizationID,
          apiKey: { ...apiKey, assistantIDs: [other] },
        }),
      ),
    ).rejects.toMatchObject({ failure: { failure: "unexpectedBody" } });
    await expect(attempt(vi.fn<typeof fetch>(async () => new Response("<html>", { status: 201 })))).rejects.toMatchObject({ failure: { failure: "unexpectedBody" } });
    await expect(attempt(vi.fn<typeof fetch>(async () => Promise.reject(new TypeError("offline"))))).rejects.toMatchObject({
      message: "Enrollment failed: responseLost",
      failure: { failure: "responseLost" },
    });
  });

  it("send the Organization ID in lower case, as the service stores it", async () => {
    const pair = generateEnrollmentKeyPair();
    const inner = answering(201, { organizationID, apiKey });
    await enroll({ serviceURL, organizationID: organizationID.toUpperCase(), privateKey: pair.privateKey, verification: "off", fetch: sealedFetch(inner) });
    const [, init] = inner.mock.calls[0] ?? [];
    expect(enrollmentRequestSchema.parse(JSON.parse(String(init?.body))).organizationID).toBe(organizationID);
  });

  it.each([
    ["an empty name", { name: "" }, "invalidName"],
    ["a name over the limit", { name: "n".repeat(81) }, "invalidName"],
    ["an Ed448 private key", { privateKey: String(generateKeyPairSync("ed448").privateKey.export({ format: "pem", type: "pkcs8" })) }, "invalidPrivateKey"],
    ["an RSA private key", { privateKey: String(generateKeyPairSync("rsa", { modulusLength: 1024 }).privateKey.export({ format: "pem", type: "pkcs8" })) }, "invalidPrivateKey"],
    ["a private key that does not parse", { privateKey: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n" }, "invalidPrivateKey"],
  ])("refuse %s with a typed failure and send nothing", async (_, change, failure) => {
    const inner = answering(201, { organizationID, apiKey });
    const error = await enroll({
      serviceURL,
      organizationID,
      privateKey: generateEnrollmentKeyPair().privateKey,
      verification: "off",
      fetch: sealedFetch(inner),
      ...change,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EnrollmentFailed);
    expect((error as EnrollmentFailed).failure).toEqual({ failure });
    expect(inner).not.toHaveBeenCalled();
  });
});
