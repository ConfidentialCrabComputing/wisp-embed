import { createPrivateKey, randomBytes, sign } from "node:crypto";
import {
  consoleLinkMessage,
  consoleLinkPath,
  memberDecisionMessage,
  memberDecisionPath,
  organizationRequestMessage,
} from "@usewisp/embed-protocol/onboarding";
import type { MemberDecisionRequest, OrganizationRequest } from "@usewisp/embed-protocol/onboarding";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { call } from "./api.js";
import { signedFields } from "./keyApproval.js";
import type { SignedAs } from "./keyApproval.js";

export type RequestedValues = Pick<OrganizationRequest, "name" | "enrollmentPublicKey" | "recoveryPublicKey" | "apiKeySecret">;

export interface RequestKeys {
  enrollment: { publicKey: string; privateKey: string };
  recovery: { publicKey: string; privateKey: string };
  apiKeySecret: string;
}

export function requestKeys(): RequestKeys {
  return { enrollment: generateEnrollmentKeyPair(), recovery: generateEnrollmentKeyPair(), apiKeySecret: randomBytes(32).toString("base64url") };
}

export function requestedValues(keys: RequestKeys, name = "Acme"): RequestedValues {
  return { name, enrollmentPublicKey: keys.enrollment.publicKey, recoveryPublicKey: keys.recovery.publicKey, apiKeySecret: keys.apiKeySecret };
}

export function signedOrganizationRequest(privateKey: string, values: RequestedValues, signedValues: RequestedValues = values, timestamp = Math.floor(Date.now() / 1000)): Record<string, unknown> {
  const requestID = randomBytes(32);
  const message = organizationRequestMessage(Uint8Array.from(requestID), timestamp, signedValues);
  return { requestID: requestID.toString("base64url"), timestamp, signature: sign(null, message, createPrivateKey(privateKey)).toString("base64url"), ...values };
}

export type ConsoleLink = { clerkOrganizationID: string; memberUserID: string };

export function signedConsoleLink(privateKey: string, as: SignedAs, link: ConsoleLink): Record<string, unknown> {
  return { ...signedFields(privateKey, as, (organizationID, requestID, timestamp) => consoleLinkMessage(organizationID, requestID, timestamp, link)), ...link };
}

export function signedMemberDecision(privateKey: string, as: SignedAs, decision: Pick<MemberDecisionRequest, "memberUserID" | "decision">): Record<string, unknown> {
  return { ...signedFields(privateKey, as, (organizationID, requestID, timestamp) => memberDecisionMessage(organizationID, requestID, timestamp, decision)), ...decision };
}

export async function linkTestConsole(serviceURL: string, organization: { organizationID: string; enrollmentPrivateKey: string }, clerkOrganizationID: string, memberUserIDs: string[] = ["user_member"]): Promise<void> {
  const [first = "user_member", ...others] = memberUserIDs;
  const as = { organizationID: organization.organizationID };
  const linked = await call(serviceURL, "POST", consoleLinkPath, { body: signedConsoleLink(organization.enrollmentPrivateKey, as, { clerkOrganizationID, memberUserID: first }) });
  if (linked.status !== 204) {
    throw new Error(`Linking the Clerk Organization answered ${linked.status}`);
  }
  for (const memberUserID of others) {
    const approved = await call(serviceURL, "POST", memberDecisionPath, { body: signedMemberDecision(organization.enrollmentPrivateKey, as, { memberUserID, decision: "approve" }) });
    if (approved.status !== 204) {
      throw new Error(`Approving a Member answered ${approved.status}`);
    }
  }
}
