import {
  enrollmentRotationMessage,
  enrollmentRotationRequestSchema,
  keyDecisionMessage,
  keyDecisionRequestSchema,
  pendingKeyReadMessage,
  pendingKeyReadRequestSchema,
} from "@usewisp/embed-protocol/keyApproval";
import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import { describe, expect, it } from "vitest";
import { generateEnrollmentKey } from "../src/enrollmentKeys.js";
import {
  approvePendingKey,
  readPendingKey,
  rejectPendingKey,
  rotateEnrollmentKey,
} from "../src/signedKeyRequests.js";
import {
  answering,
  keyID,
  requestIDOf,
  sentBody,
  sentPaths,
  signingFor,
  signs,
  wispOrganizationID,
} from "./signedFakes.js";

const pending: PendingKey = {
  keyID,
  name: "Backend",
  assistantIDs: [
    "8a2b7d4e-0c1f-4e5a-9b3c-2d1e0f9a8b7c",
    "1a2b7d4e-0c1f-4e5a-9b3c-2d1e0f9a8b7c",
  ],
  createdByMember: "user_alice",
  createdAt: "2026-12-01T10:00:00.000Z",
  pendingUntil: "2026-12-02T10:00:00.000Z",
};

describe("the signed key requests from the browser", () => {
  it("reads a pending key with a signature over the key ID", async () => {
    const inner = answering(200, pending);
    const { signer, signing } = await signingFor(inner);
    expect(await readPendingKey(signing, keyID)).toEqual({
      kind: "ok",
      value: pending,
    });
    expect(sentPaths(inner)).toEqual(["/v1/pending-api-keys/read"]);
    const sent = pendingKeyReadRequestSchema.options[0].parse(sentBody(inner));
    const message = (read: string) =>
      pendingKeyReadMessage(
        wispOrganizationID,
        requestIDOf(sent),
        sent.timestamp,
        read,
      );
    expect(signs(signer, message(keyID), sent.signature)).toBe(true);
    expect(signs(signer, message("x".repeat(22)), sent.signature)).toBe(false);
  });

  it("approves the exact name and reach it read, and returns the secret", async () => {
    const approved = { ...pending, key: `wek_${keyID}_secret` };
    const inner = answering(200, approved);
    const { signer, signing } = await signingFor(inner);
    const outcome = await approvePendingKey(signing, pending);
    expect(outcome).toEqual({
      kind: "ok",
      value: {
        keyID,
        name: "Backend",
        assistantIDs: pending.assistantIDs,
        createdByMember: "user_alice",
        createdAt: pending.createdAt,
        key: approved.key,
      },
    });
    const sent = keyDecisionRequestSchema.options[0].parse(sentBody(inner));
    expect(sent).toMatchObject({
      keyID,
      decision: "approve",
      name: "Backend",
      assistantIDs: pending.assistantIDs,
    });
    const message = (name: string) =>
      keyDecisionMessage(
        wispOrganizationID,
        requestIDOf(sent),
        sent.timestamp,
        {
          ...sent,
          name,
        },
      );
    expect(signs(signer, message("Backend"), sent.signature)).toBe(true);
    expect(signs(signer, message("Other"), sent.signature)).toBe(false);
  });

  it("rejects a pending key with a signed reject and a 204", async () => {
    const inner = answering(204);
    const { signer, signing } = await signingFor(inner);
    expect(await rejectPendingKey(signing, pending)).toEqual({
      kind: "ok",
      value: undefined,
    });
    const sent = keyDecisionRequestSchema.options[0].parse(sentBody(inner));
    expect(sent.decision).toBe("reject");
    expect(
      signs(
        signer,
        keyDecisionMessage(
          wispOrganizationID,
          requestIDOf(sent),
          sent.timestamp,
          sent,
        ),
        sent.signature,
      ),
    ).toBe(true);
  });

  it("reports pendingKeyChanged", async () => {
    const { signing } = await signingFor(
      answering(409, { error: "pendingKeyChanged" }),
    );
    expect(await approvePendingKey(signing, pending)).toEqual({
      kind: "refused",
      httpStatus: 409,
      error: "pendingKeyChanged",
    });
  });

  it("signs a rotation over the signer, both public keys and the revocation", async () => {
    const inner = answering(204);
    const { signer, signing } = await signingFor(inner);
    const next = await generateEnrollmentKey();
    const recovery = await generateEnrollmentKey();
    const change = {
      signer: "recovery" as const,
      enrollmentPublicKey: next.publicKey,
      recoveryPublicKey: recovery.publicKey,
      revokeAllKeys: true,
    };
    expect(await rotateEnrollmentKey(signing, change)).toEqual({
      kind: "ok",
      value: undefined,
    });
    expect(sentPaths(inner)).toEqual(["/v1/enrollment-key-rotations"]);
    const sent = enrollmentRotationRequestSchema.parse(sentBody(inner));
    expect(sent).toMatchObject(change);
    const message = (revokeAllKeys: boolean) =>
      enrollmentRotationMessage(
        wispOrganizationID,
        requestIDOf(sent),
        sent.timestamp,
        {
          ...change,
          revokeAllKeys,
        },
      );
    expect(signs(signer, message(true), sent.signature)).toBe(true);
    expect(signs(signer, message(false), sent.signature)).toBe(false);
  });

  it("reports recoveryKeyLocked", async () => {
    const { signer, signing } = await signingFor(
      answering(403, { error: "recoveryKeyLocked" }),
    );
    expect(
      await rotateEnrollmentKey(signing, {
        signer: "enrollment",
        enrollmentPublicKey: signer.publicKey,
        recoveryPublicKey: (await generateEnrollmentKey()).publicKey,
        revokeAllKeys: false,
      }),
    ).toEqual({ kind: "refused", httpStatus: 403, error: "recoveryKeyLocked" });
  });
});
