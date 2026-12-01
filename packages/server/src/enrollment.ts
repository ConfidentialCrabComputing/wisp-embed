import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { toB64u } from "@usewisp/embed-protocol/channelBytes";
import { enrollmentAnswerSchema, enrollmentMessage, enrollmentPath, enrollmentRequestIDBytes, enrollmentRequestSchema } from "@usewisp/embed-protocol/enrollment";
import type { EnrollmentAnswer } from "@usewisp/embed-protocol/enrollment";
import { createChannel } from "@usewisp/embed-sdk/channel";
import type { ChannelFailure } from "@usewisp/embed-sdk/channelFailure";

export interface EnrollmentKeyPair {
  publicKey: string;
  privateKey: string;
}

export interface EnrollOptions {
  serviceURL: string;
  organizationID: string;
  privateKey: string;
  name?: string;
  verification?: "off";
  fetch?: typeof fetch;
}

export interface Enrolled extends EnrollmentAnswer {
  requestID: string;
}

export type EnrollmentFailure =
  | ChannelFailure
  | { failure: "invalidName" }
  | { failure: "invalidPrivateKey" }
  | { failure: "refused"; httpStatus: number } | { failure: "replayed" } | { failure: "unexpectedBody" } | { failure: "wrongOrganization" };

export class EnrollmentFailed extends Error {
  constructor(
    message: string,
    readonly failure: EnrollmentFailure,
    readonly requestID: string,
  ) {
    super(message);
    this.name = "EnrollmentFailed";
  }
}

export function generateEnrollmentKeyPair(): EnrollmentKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: String(publicKey.export({ format: "jwk" }).x),
    privateKey: String(privateKey.export({ format: "pem", type: "pkcs8" })),
  };
}

function signatureOf(message: Uint8Array, privateKey: string, requestID: string): Buffer {
  const refusal = new EnrollmentFailed("Enrollment private key is not an Ed25519 private key", { failure: "invalidPrivateKey" }, requestID);
  let key: KeyObject;
  try {
    key = createPrivateKey(privateKey);
  } catch {
    throw refusal;
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw refusal;
  }
  return sign(null, message, key);
}

async function answerOf(answer: Response | ChannelFailure, organizationID: string, requestID: string): Promise<Enrolled> {
  if (!(answer instanceof Response)) {
    throw new EnrollmentFailed(`Enrollment failed: ${answer.failure}`, answer, requestID);
  }
  if (answer.status === 409) {
    await answer.body?.cancel();
    throw new EnrollmentFailed("Enrollment refused a replayed request", { failure: "replayed" }, requestID);
  }
  if (answer.status !== 201) {
    await answer.body?.cancel();
    throw new EnrollmentFailed(`Enrollment failed with HTTP ${answer.status}`, { failure: "refused", httpStatus: answer.status }, requestID);
  }
  const parsed = enrollmentAnswerSchema.safeParse(await answer.json().catch(() => undefined));
  if (!parsed.success) {
    throw new EnrollmentFailed("Enrollment returned an unexpected body", { failure: "unexpectedBody" }, requestID);
  }
  if (parsed.data.organizationID !== organizationID) {
    throw new EnrollmentFailed("Enrollment answered for another Organization", { failure: "wrongOrganization" }, requestID);
  }
  return { ...parsed.data, requestID };
}

/*
 * Signs a fresh enrollment request and sends it through the attested channel
 * with no credential. The key is returned only for the expected Organization.
 * The request ID is kept on success and on failure: after a lost answer, the
 * key it may have created is the one whose name ends with its first 16
 * characters.
 */
export async function enroll(options: EnrollOptions): Promise<Enrolled> {
  const requestIDBytes = new Uint8Array(randomBytes(enrollmentRequestIDBytes));
  const requestID = toB64u(requestIDBytes);
  const organizationID = options.organizationID.toLowerCase();
  if (!enrollmentRequestSchema.shape.name.safeParse(options.name).success) {
    throw new EnrollmentFailed("Enrollment name is empty, too long or contains a NUL character", { failure: "invalidName" }, requestID);
  }
  const timestamp = Math.floor(Date.now() / 1000);
  const message = enrollmentMessage(organizationID, requestIDBytes, timestamp, options.name ?? "");
  const signature = toB64u(signatureOf(message, options.privateKey, requestID));
  const body = JSON.stringify({
    organizationID,
    requestID,
    timestamp,
    signature,
    name: options.name,
  });
  const channel = createChannel({
    serviceURL: options.serviceURL,
    verification: options.verification,
    fetch: options.fetch,
  });
  try {
    const answer = await channel.request({
      method: "POST",
      path: enrollmentPath,
      headers: { "content-type": "application/json" },
      body,
    });
    return await answerOf(answer, organizationID, requestID);
  } finally {
    channel.close();
  }
}
