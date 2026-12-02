import { createPrivateKey, randomBytes, sign } from "node:crypto";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import {
  enrollmentRotationMessage,
  keyDecisionMessage,
  pendingKeyReadMessage,
} from "@usewisp/embed-protocol/keyApproval";
import type { KeyDecisionRequest } from "@usewisp/embed-protocol/keyApproval";
import type { RotationChange } from "@usewisp/embed-server/keyApproval";
import type { SignerOptions } from "@usewisp/embed-server/signedRequests";
import { defaultChannelLimits } from "../../src/channelRoutes.js";

export type Decision = Pick<
  KeyDecisionRequest,
  "keyID" | "decision" | "name" | "assistantIDs"
>;

export const signedRequestLimits = {
  ...defaultChannelLimits,
  handshakesPerSecond: 1000,
  handshakeBurst: 1000,
};

export interface SignedAs {
  organizationID: string;
  signedOrganizationID?: string;
  timestamp?: number;
}

export function signerOptions(
  serviceURL: string,
  organizationID: string,
  privateKey: string,
): SignerOptions {
  return { serviceURL, organizationID, privateKey, verification: "off" };
}

export function signedFields(
  privateKey: string,
  as: SignedAs,
  message: (
    organizationID: string,
    requestID: Bytes,
    timestamp: number,
  ) => Bytes,
): Record<string, unknown> {
  const requestID = randomBytes(32);
  const timestamp = as.timestamp ?? Math.floor(Date.now() / 1000);
  const signed = message(
    as.signedOrganizationID ?? as.organizationID,
    Uint8Array.from(requestID),
    timestamp,
  );
  return {
    organizationID: as.organizationID,
    requestID: requestID.toString("base64url"),
    timestamp,
    signature: sign(null, signed, createPrivateKey(privateKey)).toString(
      "base64url",
    ),
  };
}

export function signedRead(
  privateKey: string,
  as: SignedAs,
  keyID: string,
): Record<string, unknown> {
  return {
    ...signedFields(privateKey, as, (organizationID, requestID, timestamp) =>
      pendingKeyReadMessage(organizationID, requestID, timestamp, keyID),
    ),
    keyID,
  };
}

export function signedDecision(
  privateKey: string,
  as: SignedAs,
  decision: Decision,
): Record<string, unknown> {
  return {
    ...signedFields(privateKey, as, (organizationID, requestID, timestamp) =>
      keyDecisionMessage(organizationID, requestID, timestamp, decision),
    ),
    ...decision,
  };
}

export function signedRotation(
  privateKey: string,
  as: SignedAs,
  change: RotationChange,
): Record<string, unknown> {
  return {
    ...signedFields(privateKey, as, (organizationID, requestID, timestamp) =>
      enrollmentRotationMessage(organizationID, requestID, timestamp, change),
    ),
    ...change,
  };
}
