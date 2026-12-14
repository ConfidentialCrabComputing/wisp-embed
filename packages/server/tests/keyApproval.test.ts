import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  enrollmentRotationMessage,
  enrollmentRotationRequestSchema,
  keyDecisionMessage,
  keyDecisionRequestSchema,
  pendingKeyReadMessage,
  pendingKeyReadRequestSchema,
} from "@usewisp/embed-protocol/keyApproval";
import { describe, expect, it, vi } from "vitest";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";
import { generateEnrollmentKeyPair } from "../src/enrollment.js";
import { approvePendingKey, readPendingKey, rejectPendingKey, rotateEnrollmentKey } from "../src/keyApproval.js";
import { KeyApprovalFailed, publicKeyOf } from "../src/signedRequests.js";

const serviceURL = "http://127.0.0.1:8787";
const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const keyID = "k".repeat(22);
const pending = {
  keyID,
  name: "ci deploy",
  assistantIDs: ["b1f0c4a2-5d3e-4c1b-9a8f-2e7d6c5b4a39"],
  createdByMember: "user_alice",
  createdAt: "2026-12-02T10:00:00.000Z",
  pendingUntil: "2026-12-03T10:00:00.000Z",
};
const approved = {
  keyID,
  name: pending.name,
  assistantIDs: pending.assistantIDs,
  createdByMember: "user_alice",
  createdAt: pending.createdAt,
  key: `wek_${keyID}_${"s".repeat(43)}`,
};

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

function signerFor(inner: ReturnType<typeof answering>, privateKey: string) {
  return {
    serviceURL,
    organizationID: organizationID.toUpperCase(),
    privateKey,
    verification: "off" as const,
    fetch: sealedFetch(inner),
  };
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

describe("the signed key approval requests", () => {
  it("read a pending key with a signature by the enrollment key over the key ID", async () => {
    const pair = generateEnrollmentKeyPair();
    const inner = answering(200, pending);
    expect(
      await readPendingKey(signerFor(inner, pair.privateKey), keyID),
    ).toEqual(pending);
    expect(sentPath(inner)).toBe("/v1/pending-api-keys/read");
    const sent = pendingKeyReadRequestSchema.options[0].parse(sentBody(inner));
    expect(sent.organizationID).toBe(organizationID);
    const message = pendingKeyReadMessage(
      organizationID,
      fromB64u(sent.requestID) ?? new Uint8Array(0),
      sent.timestamp,
      keyID,
    );
    expect(verifies(message, pair.publicKey, sent.signature)).toBe(true);
    expect(
      verifies(message, generateEnrollmentKeyPair().publicKey, sent.signature),
    ).toBe(false);
  });

  it("approve the exact name and reach that the read returned, and return the secret", async () => {
    const pair = generateEnrollmentKeyPair();
    const inner = answering(200, approved);
    expect(
      await approvePendingKey(signerFor(inner, pair.privateKey), pending),
    ).toEqual(approved);
    expect(sentPath(inner)).toBe("/v1/pending-api-keys/decision");
    const sent = keyDecisionRequestSchema.options[0].parse(sentBody(inner));
    expect(sent).toMatchObject({
      keyID,
      decision: "approve",
      name: "ci deploy",
      assistantIDs: pending.assistantIDs,
    });
    const requestID = fromB64u(sent.requestID) ?? new Uint8Array(0);
    expect(
      verifies(
        keyDecisionMessage(organizationID, requestID, sent.timestamp, sent),
        pair.publicKey,
        sent.signature,
      ),
    ).toBe(true);
    expect(
      verifies(
        keyDecisionMessage(organizationID, requestID, sent.timestamp, {
          ...sent,
          assistantIDs: null,
        }),
        pair.publicKey,
        sent.signature,
      ),
    ).toBe(false);
    expect(
      verifies(
        keyDecisionMessage(organizationID, requestID, sent.timestamp, {
          ...sent,
          decision: "reject",
        }),
        pair.publicKey,
        sent.signature,
      ),
    ).toBe(false);
  });

  it("reject a pending key with a signed reject decision and a 204", async () => {
    const pair = generateEnrollmentKeyPair();
    const inner = answering(204);
    await rejectPendingKey(signerFor(inner, pair.privateKey), pending);
    expect(keyDecisionRequestSchema.options[0].parse(sentBody(inner)).decision).toBe(
      "reject",
    );
  });

  it("sign a rotation over the signer, both public keys and the revocation", async () => {
    const pair = generateEnrollmentKeyPair();
    const next = generateEnrollmentKeyPair();
    const recovery = generateEnrollmentKeyPair();
    const inner = answering(204);
    const change = {
      signer: "enrollment" as const,
      enrollmentPublicKey: next.publicKey,
      recoveryPublicKey: recovery.publicKey,
      revokeAllKeys: true,
    };
    await rotateEnrollmentKey(signerFor(inner, pair.privateKey), change);
    expect(sentPath(inner)).toBe("/v1/enrollment-key-rotations");
    const sent = enrollmentRotationRequestSchema.parse(sentBody(inner));
    expect(sent).toMatchObject(change);
    const requestID = fromB64u(sent.requestID) ?? new Uint8Array(0);
    expect(
      verifies(
        enrollmentRotationMessage(
          organizationID,
          requestID,
          sent.timestamp,
          change,
        ),
        pair.publicKey,
        sent.signature,
      ),
    ).toBe(true);
    expect(
      verifies(
        enrollmentRotationMessage(organizationID, requestID, sent.timestamp, {
          ...change,
          revokeAllKeys: false,
        }),
        pair.publicKey,
        sent.signature,
      ),
    ).toBe(false);
  });

  it("report a refusal with its HTTP status and error code", async () => {
    const pair = generateEnrollmentKeyPair();
    const failed = await approvePendingKey(
      signerFor(
        answering(409, { error: "pendingKeyChanged" }),
        pair.privateKey,
      ),
      pending,
    ).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(KeyApprovalFailed);
    expect((failed as KeyApprovalFailed).failure).toEqual({
      failure: "refused",
      httpStatus: 409,
      error: "pendingKeyChanged",
    });
    const noBody = await rejectPendingKey(
      signerFor(answering(401), pair.privateKey),
      pending,
    ).catch((error: unknown) => error);
    expect((noBody as KeyApprovalFailed).failure).toEqual({
      failure: "refused",
      httpStatus: 401,
      error: "",
    });
  });

  it("refuse an answer that is not the expected body", async () => {
    const pair = generateEnrollmentKeyPair();
    const failed = await readPendingKey(
      signerFor(answering(200, { keyID }), pair.privateKey),
      keyID,
    ).catch((error: unknown) => error);
    expect((failed as KeyApprovalFailed).failure).toEqual({
      failure: "unexpectedBody",
    });
  });

  it("refuse a private key that is not Ed25519, before anything is sent", async () => {
    const inner = answering(200, pending);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString();
    for (const privateKey of [rsa, "not a key"]) {
      const failed = await readPendingKey(
        signerFor(inner, privateKey),
        keyID,
      ).catch((error: unknown) => error);
      expect((failed as KeyApprovalFailed).failure).toEqual({
        failure: "invalidPrivateKey",
      });
    }
    expect(inner).not.toHaveBeenCalled();
  });

  it("report a channel failure", async () => {
    const pair = generateEnrollmentKeyPair();
    const unreachable = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed");
    });
    const failed = await readPendingKey(
      {
        serviceURL,
        organizationID,
        privateKey: pair.privateKey,
        verification: "off",
        fetch: unreachable,
      },
      keyID,
    ).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(KeyApprovalFailed);
    expect((failed as KeyApprovalFailed).message).toMatch(/The request failed/);
  });

  it("derive the public key from the private key", () => {
    const pair = generateEnrollmentKeyPair();
    expect(publicKeyOf(pair.privateKey)).toBe(pair.publicKey);
  });
});
