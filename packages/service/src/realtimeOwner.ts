import type { RealtimeRefusal } from "@usewisp/embed-protocol/realtimeDictation";
import type { UsageScope } from "./usageLedger.js";

export type StartAnswer = { kind: "accepted"; acceptanceID: string } | { kind: "refused"; refusal: RealtimeRefusal; retryAfterSeconds?: number };

export interface RealtimeStartRequest {
  scope: UsageScope;
  dictationID: string;
  language: string;
  roomBytes: number;
  origins: readonly string[];
  clerkOrganizationID: () => Promise<string | undefined>;
}

export interface RealtimeOwner {
  key: string;
  place: string;
  organizationID: string;
}

export interface LiveCall {
  owner: RealtimeOwner;
  acceptanceID: string;
  origin: string | undefined;
}

export function ownerOf(scope: UsageScope, dictationID: string): RealtimeOwner {
  const endUser = scope.endUserHash.toString("hex");
  return { key: `${scope.organizationID}/${scope.assistantID}/${endUser}/${dictationID}`, place: `${scope.organizationID}/${endUser}`, organizationID: scope.organizationID };
}
