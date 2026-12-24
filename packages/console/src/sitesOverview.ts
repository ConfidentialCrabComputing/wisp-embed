import type { BackOfficeKey } from "@usewisp/embed-protocol/backOfficeKey";
import type { Installation } from "@usewisp/embed-protocol/installation";
import type { Assistant } from "./assistantForm.js";
import { tokensPerConversation } from "./connectSteps.js";
import type { Usage } from "./managementAPI.js";
import { siteState } from "./siteState.js";
import type { SiteState } from "./siteState.js";

export interface SiteRow {
  installation: Installation;
  assistant: Assistant | undefined;
  state: SiteState;
  /** The Assistant of the back office of this site, when one is connected. */
  staff: Assistant | undefined;
  used: number;
  /** How many other sites the same Assistant serves. They share what it used. */
  sharedWith: number;
  most: number | undefined;
}

function tokensOf(usage: Usage | undefined, assistantID: string): number {
  const counted = usage?.assistants.find((entry) => entry.assistantID === assistantID);
  return (counted?.inputTokens ?? 0) + (counted?.outputTokens ?? 0);
}

/** A number of conversations that a person can picture. Any use at all counts as one. */
export function conversationsUsed(tokens: number): number {
  if (tokens <= 0) {
    return 0;
  }
  return Math.max(1, Math.round(tokens / tokensPerConversation));
}

/** The Assistants that answer at one address now, or the last one that did. What a new connection replaced stays in Assistants. */
function current(installations: Installation[]): Installation[] {
  return installations.filter((installation) => {
    const here = installations.filter((entry) => entry.siteOrigin === installation.siteOrigin);
    if (here.some((entry) => entry.active)) {
      return installation.active;
    }
    return here.every((entry) => entry.createdAt <= installation.createdAt);
  });
}

/** One line for each site: who answers there, whether visitors see it, and what its visitors used this month, of the smaller of its own limit and the one for all sites. */
export function sitesOverview({ installations, assistants, backOfficeKeys, usage, hidden = new Set() }: { installations: Installation[]; assistants: Assistant[]; backOfficeKeys: BackOfficeKey[]; usage: Usage | undefined; hidden?: Set<string> }): SiteRow[] {
  const forAll = usage?.organization.monthlyTokenLimit ?? Infinity;
  const inBackOffices = assistants.filter((assistant) => backOfficeKeys.some((key) => key.assistantID === assistant.assistantID));
  return current(installations).map((installation) => {
    const assistant = assistants.find((entry) => entry.assistantID === installation.assistantID);
    let state = siteState(installation, assistant);
    if (state === "live" && hidden.has(installation.siteOrigin)) {
      state = "preview";
    }
    return {
      installation,
      assistant,
      state,
      sharedWith: installations.filter((entry) => entry.assistantID === installation.assistantID).length - 1,
      staff: inBackOffices.findLast((entry) => entry.document.allowedOrigins.includes(installation.siteOrigin)),
      used: conversationsUsed(tokensOf(usage, installation.assistantID)),
      most: assistant?.document.limits.tokensPerMonth && conversationsUsed(Math.min(assistant.document.limits.tokensPerMonth, forAll)),
    };
  });
}
