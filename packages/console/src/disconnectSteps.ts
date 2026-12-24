import type { Installation } from "@usewisp/embed-protocol/installation";
import type { BackOfficeKey } from "@usewisp/embed-protocol/backOfficeKey";
import type { DisconnectRequest } from "./connectRequest.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import { otherSitesOf, valueOf } from "./siteInstallations.js";

export interface SiteLink {
  installation?: Installation;
  key?: BackOfficeKey;
  /** Other sites that show the same public Assistant, which goes on there. */
  otherSites: string[];
}

export const linkOfAnotherSite = "This request names the connection of another site, so nothing was changed. Go back to your shop and press Disconnect there again.";

/*
 * What this Organization still has of the connection that the request names.
 * The identifiers come from a link that anyone could write, so each one must
 * belong to the site that the Member is shown.
 */
export async function readSiteLink(api: ManagementAPI, request: DisconnectRequest): Promise<SiteLink> {
  const [listed, keys, assistants] = await Promise.all([api.listInstallations().then(valueOf), api.listBackOfficeKeys().then(valueOf), api.listAssistants().then(valueOf)]);
  const installation = listed.installations.find((entry) => entry.installationID === request.installationID);
  const key = keys.find((entry) => entry.keyID === request.keyID);
  const staff = assistants.find((assistant) => assistant.assistantID === key?.assistantID);
  const foreignKey = key !== undefined && (key.assistantID !== request.staffAssistantID || !staff?.document.allowedOrigins.includes(request.siteOrigin));
  if (foreignKey || (installation && installation.siteOrigin !== request.siteOrigin)) {
    throw new Error(linkOfAnotherSite);
  }
  let otherSites: string[] = [];
  if (installation) {
    otherSites = otherSitesOf(listed.installations, installation);
  }
  return { installation, key, otherSites };
}

function goneOr(outcome: Outcome<unknown>): void {
  if (outcome.kind !== "refused" || outcome.status !== 404) {
    valueOf(outcome);
  }
}

/*
 * Turns the public Assistant off, then its installation, then revokes the
 * key of the back office. It reads what is left each time, so a second try
 * after a failure ends the rest. done is called after each part.
 */
export async function disconnectSite(api: ManagementAPI, request: DisconnectRequest, done: (part: "site" | "staff") => void): Promise<void> {
  const { installation, key, otherSites } = await readSiteLink(api, request);
  if (installation) {
    if (otherSites.length === 0) {
      goneOr(await api.setPublicAccess(installation.assistantID, false));
    }
    if (installation.active) {
      goneOr(await api.setInstallationActive(installation.installationID, false));
    }
  }
  done("site");
  if (key) {
    goneOr(await api.revokeBackOfficeKey(key.keyID));
  }
  done("staff");
}
