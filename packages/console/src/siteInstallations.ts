import type { Installation } from "@usewisp/embed-protocol/installation";
import type { StarterPack } from "@wisp-embed/connector/pack";
import type { Assistant } from "./assistantForm.js";
import type { ConnectRequest } from "./connectRequest.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import { outcomeText } from "./outcomeText.js";

export interface KeptSite {
  installation: Installation;
  open: Assistant;
  staff?: Assistant;
}

export interface FoundSite {
  panelBase: string;
  kept?: KeptSite;
  /** Another Assistant that already shows on the site and does not come from an extension. */
  other?: Assistant;
}

function plainText(outcome: Exclude<Outcome<unknown>, { kind: "ok" }>): string {
  if (outcome.kind === "unknown") {
    return "Wisp did not confirm this step. Try again: it goes on from where it stopped.";
  }
  if (outcome.kind === "refused" && outcome.status >= 500) {
    return "Wisp does not answer now. Wait a minute, then try again.";
  }
  return outcomeText(outcome);
}

/** The value, or an error that says in ordinary words what to do. Every step of a connection can run again. */
export function valueOf<T>(outcome: Outcome<T>): T {
  if (outcome.kind !== "ok") {
    throw new Error(plainText(outcome));
  }
  return outcome.value;
}

/** The other sites that show the same Assistant now. */
export function otherSitesOf(installations: Installation[], installation: Pick<Installation, "installationID" | "assistantID">): string[] {
  return installations.filter((entry) => entry.active && entry.assistantID === installation.assistantID && entry.installationID !== installation.installationID).map((entry) => entry.siteOrigin);
}

function sharesTools(assistant: Assistant, tools: { name: string }[]): boolean {
  return assistant.document.clientTools.some((tool) => tools.some((known) => known.name === tool.name));
}

/*
 * What this site already has. An earlier connection made its two Assistants
 * one after the other, so among several pairs the staff Assistant that goes
 * with a public one is the one created closest to it. The public one that
 * visitors see now comes first, then the latest.
 */
export async function findSite(api: ManagementAPI, pack: StarterPack, request: ConnectRequest): Promise<FoundSite> {
  const [listed, assistants] = await Promise.all([api.listInstallations().then(valueOf), api.listAssistants().then(valueOf)]);
  const shown = listed.installations.flatMap((installation) => {
    const open = assistants.find((assistant) => assistant.assistantID === installation.assistantID);
    if (!open || installation.siteOrigin !== request.siteOrigin) {
      return [];
    }
    return [{ installation, open }];
  });
  const rank = ({ installation, open }: KeptSite) => `${Number(installation.active)}${Number(open.document.publicAccess === true)}${installation.createdAt}`;
  const [latest] = shown.filter(({ open }) => sharesTools(open, pack.public.tools)).sort((one, other) => rank(other).localeCompare(rank(one)));
  if (!latest) {
    return { panelBase: listed.panelBase, other: shown.find(({ installation }) => installation.active)?.open };
  }
  const apart = (assistant: Assistant) => Math.abs(Date.parse(assistant.createdAt) - Date.parse(latest.open.createdAt));
  const [staff] = assistants
    .filter(({ document }) => (document.access ?? "endUser") === "endUser" && document.allowedOrigins.includes(request.siteOrigin))
    .filter((assistant) => sharesTools(assistant, pack.staff.tools))
    .sort((one, other) => apart(one) - apart(other));
  return { panelBase: listed.panelBase, kept: { ...latest, staff } };
}
