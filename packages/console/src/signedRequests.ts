import { randomBytes, toB64u } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { enrollmentRequestIDBytes } from "@usewisp/embed-protocol/enrollment";
import type { EnrollmentRotationRequest } from "@usewisp/embed-protocol/keyApproval";
import {
  apiKeyOf,
  consoleLinkMessage,
  consoleLinkPath,
  memberDecisionMessage,
  memberDecisionPath,
  organizationRequestAnswerSchema,
  organizationRequestMessage,
  organizationRequestPath,
} from "@usewisp/embed-protocol/onboarding";
import type { MemberDecisionRequest } from "@usewisp/embed-protocol/onboarding";
import { createChannel } from "@usewisp/embed-sdk/channel";
import type { Passkey } from "@usewisp/embed-protocol/passkeys";
import type { EnrollmentSigner } from "./enrollmentKeys.js";
import type { PasskeySigner } from "./passkeyBrowser.js";
import type {
  APIKey,
  Outcome,
  WispOrganization,
} from "./managementAPI.js";

export interface SignedConnection {
  serviceURL: string;
  verification?: "off";
  fetch?: typeof fetch;
  readOrganization?: () => Promise<Outcome<WispOrganization>>;
  listAPIKeys?: () => Promise<Outcome<APIKey[]>>;
  listApprovedMembers?: () => Promise<Outcome<string[]>>;
  listPasskeys?: () => Promise<Outcome<Passkey[]>>;
}

export interface Signing {
  connection: SignedConnection;
  signer: EnrollmentSigner | PasskeySigner;
  organizationID: string;
}

export interface KeySigning extends Signing {
  signer: EnrollmentSigner;
}

export function keySigningOf(signing: Signing | undefined): KeySigning | undefined {
  if (signing?.signer.kind !== "key") {
    return undefined;
  }
  return { ...signing, signer: signing.signer };
}

export type SignedOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "refused"; httpStatus: number; error: string }
  | { kind: "unknown" };

export interface OrganizationValues {
  name: string;
  enrollment: EnrollmentSigner;
  recoveryPublicKey: string;
  apiKeySecret: string;
}

export interface RequestedOrganization {
  organizationID: string;
  keyID: string;
  apiKey: string;
}

export type RotationChange = Pick<
  EnrollmentRotationRequest,
  "signer" | "enrollmentPublicKey" | "recoveryPublicKey" | "revokeAllKeys"
>;

interface Schema<T> {
  safeParse: (
    value: unknown,
  ) => { success: true; data: T } | { success: false };
}

const uncertainFailures = new Set([
  "requestRejected",
  "responseLost",
  "streamBroken",
]);

export async function signedFields(
  signer: EnrollmentSigner,
  organizationID: string,
  message: (
    organizationID: string,
    requestID: Bytes,
    timestamp: number,
  ) => Bytes,
) {
  const lowercase = organizationID.toLowerCase();
  const requestID = randomBytes(enrollmentRequestIDBytes);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signer.sign(message(lowercase, requestID, timestamp));
  return {
    organizationID: lowercase,
    requestID: toB64u(requestID),
    timestamp,
    signature: toB64u(signature),
  };
}

export const passkeyNotUsed: SignedOutcome<never> = {
  kind: "refused",
  httpStatus: 0,
  error: "passkeyNotUsed",
};

/*
 * Signs with the enrollment key, or asks the browser for a passkey assertion
 * whose challenge is the SHA-256 of the same message. Undefined when the
 * passkey prompt was cancelled.
 */
export async function operationalFields(
  signing: Signing,
  message: (
    organizationID: string,
    requestID: Bytes,
    timestamp: number,
  ) => Bytes,
) {
  const signer = signing.signer;
  if (signer.kind === "key") {
    return signedFields(signer, signing.organizationID, message);
  }
  const organizationID = signing.organizationID.toLowerCase();
  const requestID = randomBytes(enrollmentRequestIDBytes);
  const timestamp = Math.floor(Date.now() / 1000);
  const passkey = await signer.assert(message(organizationID, requestID, timestamp));
  if (!passkey) {
    return undefined;
  }
  return { organizationID, requestID: toB64u(requestID), timestamp, passkey };
}

export async function send(
  connection: SignedConnection,
  path: string,
  body: object,
): Promise<Response | SignedOutcome<never>> {
  const channel = createChannel({
    serviceURL: connection.serviceURL,
    verification: connection.verification,
    fetch: connection.fetch,
  });
  try {
    const answer = await channel.request({
      method: "POST",
      path,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (answer instanceof Response) {
      return answer;
    }
    if (uncertainFailures.has(answer.failure)) {
      return { kind: "unknown" };
    }
    return { kind: "refused", httpStatus: 0, error: answer.failure };
  } catch {
    return { kind: "unknown" };
  } finally {
    channel.close();
  }
}

async function refusalOf(answer: Response): Promise<SignedOutcome<never>> {
  const body: unknown = await answer.json().catch(() => undefined);
  const error = (body as { error?: unknown } | undefined)?.error;
  return {
    kind: "refused",
    httpStatus: answer.status,
    error: String(error ?? "failed"),
  };
}

export async function readBody<T>(
  answer: Response | SignedOutcome<never>,
  statuses: number[],
  schema: Schema<T>,
): Promise<SignedOutcome<T>> {
  if (!(answer instanceof Response)) {
    return answer;
  }
  if (!statuses.includes(answer.status)) {
    return refusalOf(answer);
  }
  const parsed = schema.safeParse(await answer.json().catch(() => undefined));
  if (!parsed.success) {
    return { kind: "unknown" };
  }
  return { kind: "ok", value: parsed.data };
}

export async function readNoContent(
  answer: Response | SignedOutcome<never>,
): Promise<SignedOutcome<void>> {
  if (!(answer instanceof Response)) {
    return answer;
  }
  if (answer.status !== 204) {
    return refusalOf(answer);
  }
  return { kind: "ok", value: undefined };
}

/*
 * Asks Wisp for a new Organization, signed by the new enrollment key. The
 * service answers 201 for a new Organization, or 200 with the same IDs when
 * the same keys and secret arrive again after a lost answer.
 */
export async function requestOrganization(
  connection: SignedConnection,
  values: OrganizationValues,
): Promise<SignedOutcome<RequestedOrganization>> {
  const fields = {
    name: values.name,
    enrollmentPublicKey: values.enrollment.publicKey,
    recoveryPublicKey: values.recoveryPublicKey,
    apiKeySecret: values.apiKeySecret,
  };
  const { requestID, timestamp, signature } = await signedFields(
    values.enrollment,
    "",
    (_, requestIDBytes, time) =>
      organizationRequestMessage(requestIDBytes, time, fields),
  );
  const outcome = await readBody(
    await send(connection, organizationRequestPath, {
      requestID,
      timestamp,
      signature,
      ...fields,
    }),
    [200, 201],
    organizationRequestAnswerSchema,
  );
  if (outcome.kind !== "ok") {
    return outcome;
  }
  return {
    kind: "ok",
    value: {
      ...outcome.value,
      apiKey: apiKeyOf(outcome.value.keyID, values.apiKeySecret),
    },
  };
}

export async function linkConsole(
  signing: Signing,
  link: { clerkOrganizationID: string; memberUserID: string },
): Promise<SignedOutcome<void>> {
  const fields = await operationalFields(
    signing,
    (organizationID, requestID, timestamp) =>
      consoleLinkMessage(organizationID, requestID, timestamp, link),
  );
  if (!fields) {
    return passkeyNotUsed;
  }
  return readNoContent(
    await send(signing.connection, consoleLinkPath, { ...fields, ...link }),
  );
}

export async function decideMember(
  signing: Signing,
  decision: Pick<MemberDecisionRequest, "memberUserID" | "decision">,
): Promise<SignedOutcome<void>> {
  const fields = await operationalFields(
    signing,
    (organizationID, requestID, timestamp) =>
      memberDecisionMessage(organizationID, requestID, timestamp, decision),
  );
  if (!fields) {
    return passkeyNotUsed;
  }
  return readNoContent(
    await send(signing.connection, memberDecisionPath, {
      ...fields,
      ...decision,
    }),
  );
}
