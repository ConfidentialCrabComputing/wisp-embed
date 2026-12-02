import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
} from "node:crypto";
import type { KeyObject } from "node:crypto";
import { toB64u } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { enrollmentRequestIDBytes } from "@usewisp/embed-protocol/enrollment";
import {
  approvedKeySchema,
  enrollmentRotationMessage,
  enrollmentRotationPath,
  keyDecisionMessage,
  keyDecisionPath,
  pendingKeyReadMessage,
  pendingKeyReadPath,
  pendingKeySchema,
} from "@usewisp/embed-protocol/keyApproval";
import type {
  ApprovedKey,
  EnrollmentRotationRequest,
  PendingKey,
} from "@usewisp/embed-protocol/keyApproval";
import { createChannel } from "@usewisp/embed-sdk/channel";
import type { ChannelFailure } from "@usewisp/embed-sdk/channelFailure";

export interface SignerOptions {
  serviceURL: string;
  organizationID: string;
  privateKey: string;
  verification?: "off";
  fetch?: typeof fetch;
}

export type KeyApprovalFailure =
  | ChannelFailure
  | { failure: "invalidPrivateKey" }
  | { failure: "refused"; httpStatus: number; error: string }
  | { failure: "unexpectedBody" };

export class KeyApprovalFailed extends Error {
  constructor(
    message: string,
    readonly failure: KeyApprovalFailure,
  ) {
    super(message);
    this.name = "KeyApprovalFailed";
  }
}

interface Signed {
  organizationID: string;
  requestID: string;
  timestamp: number;
  signature: string;
}

function privateKeyOf(privateKey: string): KeyObject {
  try {
    const key = createPrivateKey(privateKey);
    if (key.asymmetricKeyType === "ed25519") {
      return key;
    }
  } catch {
    throw new KeyApprovalFailed(
      "The private key is not an Ed25519 private key",
      { failure: "invalidPrivateKey" },
    );
  }
  throw new KeyApprovalFailed("The private key is not an Ed25519 private key", {
    failure: "invalidPrivateKey",
  });
}

export function publicKeyOf(privateKey: string): string {
  return String(
    createPublicKey(privateKeyOf(privateKey)).export({ format: "jwk" }).x,
  );
}

function signed(
  options: SignerOptions,
  message: (requestID: Bytes, timestamp: number) => Bytes,
): Signed {
  const key = privateKeyOf(options.privateKey);
  const requestIDBytes = Uint8Array.from(randomBytes(enrollmentRequestIDBytes));
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    organizationID: options.organizationID.toLowerCase(),
    requestID: toB64u(requestIDBytes),
    timestamp,
    signature: toB64u(
      Uint8Array.from(sign(null, message(requestIDBytes, timestamp), key)),
    ),
  };
}

async function send(
  options: SignerOptions,
  path: string,
  body: object,
): Promise<Response> {
  const channel = createChannel({
    serviceURL: options.serviceURL,
    verification: options.verification,
    fetch: options.fetch,
  });
  try {
    const answer = await channel.request({
      method: "POST",
      path,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!(answer instanceof Response)) {
      throw new KeyApprovalFailed(
        `The request failed: ${answer.failure}`,
        answer,
      );
    }
    return answer;
  } finally {
    channel.close();
  }
}

interface Schema<T> {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false };
}

async function refusal(answer: Response): Promise<KeyApprovalFailed> {
  const body = (await answer.json().catch(() => ({}))) as { error?: unknown };
  return new KeyApprovalFailed(`The service refused with HTTP ${answer.status}`, { failure: "refused", httpStatus: answer.status, error: String(body.error ?? "") });
}

async function expect<T>(answer: Response, status: number, schema: Schema<T>): Promise<T> {
  if (answer.status !== status) {
    throw await refusal(answer);
  }
  const parsed = schema.safeParse(await answer.json().catch(() => undefined));
  if (!parsed.success) {
    throw new KeyApprovalFailed("The service answered with an unexpected body", { failure: "unexpectedBody" });
  }
  return parsed.data;
}

async function expectNoContent(answer: Response): Promise<void> {
  if (answer.status !== 204) {
    throw await refusal(answer);
  }
}

export async function readPendingKey(
  options: SignerOptions,
  keyID: string,
): Promise<PendingKey> {
  const fields = signed(options, (requestID, timestamp) =>
    pendingKeyReadMessage(
      options.organizationID.toLowerCase(),
      requestID,
      timestamp,
      keyID,
    ),
  );
  return expect(
    await send(options, pendingKeyReadPath, { ...fields, keyID }),
    200,
    pendingKeySchema,
  );
}

async function sendDecision(
  options: SignerOptions,
  pending: PendingKey,
  decision: "approve" | "reject",
): Promise<Response> {
  const fields = {
    keyID: pending.keyID,
    decision,
    name: pending.name,
    assistantIDs: pending.assistantIDs,
  };
  const signature = signed(options, (requestID, timestamp) =>
    keyDecisionMessage(
      options.organizationID.toLowerCase(),
      requestID,
      timestamp,
      fields,
    ),
  );
  return send(options, keyDecisionPath, { ...signature, ...fields });
}

export async function approvePendingKey(
  options: SignerOptions,
  pending: PendingKey,
): Promise<ApprovedKey> {
  return expect(
    await sendDecision(options, pending, "approve"),
    200,
    approvedKeySchema,
  );
}

export async function rejectPendingKey(
  options: SignerOptions,
  pending: PendingKey,
): Promise<void> {
  await expectNoContent(await sendDecision(options, pending, "reject"));
}

export type RotationChange = Pick<
  EnrollmentRotationRequest,
  "signer" | "enrollmentPublicKey" | "recoveryPublicKey" | "revokeAllKeys"
>;

/*
 * Replaces the enrollment public key, and sets the recovery public key when
 * the change names one. The private key signs as the signer the change names:
 * the current enrollment key, or the recovery key.
 */
export async function rotateEnrollmentKey(
  options: SignerOptions,
  change: RotationChange,
): Promise<void> {
  const fields = signed(options, (requestID, timestamp) =>
    enrollmentRotationMessage(
      options.organizationID.toLowerCase(),
      requestID,
      timestamp,
      change,
    ),
  );
  await expectNoContent(
    await send(options, enrollmentRotationPath, { ...fields, ...change }),
  );
}
