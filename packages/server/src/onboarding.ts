import { createHash, randomBytes } from "node:crypto";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  apiKeyOf,
  apiKeySecretBytes,
  consoleLinkMessage,
  consoleLinkPath,
  fingerprintOf,
  memberDecisionMessage,
  memberDecisionPath,
  organizationRequestAnswerSchema,
  organizationRequestMessage,
  organizationRequestPath,
} from "@usewisp/embed-protocol/onboarding";
import type {
  MemberDecisionRequest,
  OrganizationRequest,
} from "@usewisp/embed-protocol/onboarding";
import { expect, expectNoContent, send, signed } from "./signedRequests.js";
import type { SignerOptions } from "./signedRequests.js";

export type ConnectionOptions = Omit<
  SignerOptions,
  "organizationID" | "privateKey"
>;

export interface OrganizationValues {
  name: string;
  enrollmentPrivateKey: string;
  enrollmentPublicKey: string;
  recoveryPublicKey: string;
  apiKeySecret: string;
}

export interface RequestedOrganization {
  organizationID: string;
  keyID: string;
  apiKey: string;
}

export function generateAPIKeySecret(): string {
  return randomBytes(apiKeySecretBytes).toString("base64url");
}

export function fingerprintOfPublicKey(publicKey: string): string {
  return fingerprintOf(
    Uint8Array.from(
      createHash("sha256")
        .update(fromB64u(publicKey) ?? new Uint8Array(0))
        .digest(),
    ),
  );
}

/*
 * Asks Wisp for a new Organization, signed by the new enrollment key. The
 * service answers 201 for a new Organization, or 200 with the same IDs when
 * the same keys and secret arrive again after a lost answer, so the caller
 * can resend the values it saved before the first attempt.
 */
export async function requestOrganization(
  connection: ConnectionOptions,
  values: OrganizationValues,
): Promise<RequestedOrganization> {
  const fields: Pick<
    OrganizationRequest,
    "name" | "enrollmentPublicKey" | "recoveryPublicKey" | "apiKeySecret"
  > = {
    name: values.name,
    enrollmentPublicKey: values.enrollmentPublicKey,
    recoveryPublicKey: values.recoveryPublicKey,
    apiKeySecret: values.apiKeySecret,
  };
  const options = {
    ...connection,
    organizationID: "",
    privateKey: values.enrollmentPrivateKey,
  };
  const { requestID, timestamp, signature } = signed(
    options,
    (requestIDBytes, time) =>
      organizationRequestMessage(requestIDBytes, time, fields),
  );
  const answer = await send(options, organizationRequestPath, {
    requestID,
    timestamp,
    signature,
    ...fields,
  });
  let status = 201;
  if (answer.status === 200) {
    status = 200;
  }
  const created = await expect(answer, status, organizationRequestAnswerSchema);
  return { ...created, apiKey: apiKeyOf(created.keyID, values.apiKeySecret) };
}

export async function linkConsole(
  options: SignerOptions,
  link: { clerkOrganizationID: string; memberUserID: string },
): Promise<void> {
  const fields = signed(options, (requestID, timestamp) =>
    consoleLinkMessage(
      options.organizationID.toLowerCase(),
      requestID,
      timestamp,
      link,
    ),
  );
  await expectNoContent(
    await send(options, consoleLinkPath, { ...fields, ...link }),
  );
}

export async function decideMember(
  options: SignerOptions,
  decision: Pick<MemberDecisionRequest, "memberUserID" | "decision">,
): Promise<void> {
  const fields = signed(options, (requestID, timestamp) =>
    memberDecisionMessage(
      options.organizationID.toLowerCase(),
      requestID,
      timestamp,
      decision,
    ),
  );
  await expectNoContent(
    await send(options, memberDecisionPath, { ...fields, ...decision }),
  );
}
