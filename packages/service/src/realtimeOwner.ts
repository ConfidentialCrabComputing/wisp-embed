import type { RealtimeRefusal } from "@usewisp/embed-protocol/realtimeDictation";
import type { RealtimeEvents } from "./realtimeEvents.js";
import type { RealtimeStream } from "./realtimeStream.js";
import type { LinkRefusal } from "./turnStore.js";
import type { UsageScope } from "./usageLedger.js";

export type OrganizationLink = { kind: "linked"; clerkOrganizationID: string } | { kind: "refused"; refusal: LinkRefusal };

export type StartAnswer = { kind: "accepted"; acceptanceID: string } | { kind: "refused"; refusal: RealtimeRefusal; retryAfterSeconds?: number; retryAt?: string };

export interface AssistantSwitches {
  dictation: boolean;
  realtimeDictation: boolean;
  allowedOrigins: readonly string[];
  limits: { dictationSecondsPerDay?: number };
  access?: string;
  publicAccess?: boolean;
}

export interface AssistantVersion {
  document: AssistantSwitches;
  updatedAt: string;
}

export interface RealtimeAccess {
  origins: readonly string[];
  assistantUpdatedAt: string;
  dictationSecondsPerDay: number | undefined;
}

export interface RealtimeStartRequest {
  scope: UsageScope;
  dictationID: string;
  language: string;
  roomBytes: number;
  assistant: AssistantVersion;
  currentAssistant: () => Promise<AssistantVersion | undefined>;
  organizationLink: () => Promise<OrganizationLink>;
  secondsLeft: (limit: number) => Promise<{ left: number; retryAt: string }>;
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

export type RealtimeEntry =
  | ({ state: "opening"; acceptanceID: string; place: string; abort: AbortController; answer: Promise<StartAnswer> } & RealtimeAccess)
  | ({ state: "live"; acceptanceID: string; place: string; stream: RealtimeStream } & RealtimeAccess)
  | ({ state: "ended"; acceptanceID: string | undefined; place: string; events: RealtimeEvents | undefined; expiresAt: number; refusal?: Extract<StartAnswer, { kind: "refused" }> } & RealtimeAccess);

/*
 * A dictation belongs to its holder, the End User with the Browser Key on a
 * browserKey Assistant, so each new channel must prove the same key to
 * continue it. Its place stays the End User's, so one End User has one
 * dictation in progress across keys.
 */
export function ownerOf(scope: UsageScope, dictationID: string): RealtimeOwner {
  const endUser = scope.endUserHash.toString("hex");
  return { key: `${scope.organizationID}/${scope.assistantID}/${scope.holderHash.toString("hex")}/${dictationID}`, place: `${scope.organizationID}/${endUser}`, organizationID: scope.organizationID };
}

/*
 * The End Users with a dictation in progress in this process, clip or
 * realtime, one place each.
 */
export function createPlaces() {
  const taken = new Set<string>();
  return {
    has: (place: string) => taken.has(place),
    take: (place: string) => {
      if (taken.has(place)) {
        return false;
      }
      taken.add(place);
      return true;
    },
    release: (place: string) => {
      taken.delete(place);
    },
  };
}
