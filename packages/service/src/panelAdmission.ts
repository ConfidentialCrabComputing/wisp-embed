import { isPanelOrigin } from "@usewisp/embed-protocol/panelOrigin";
import type { StoredAssistant } from "./assistants.js";
import type { Queryable } from "./database.js";
import { readPanelInstallation } from "./installations.js";
import type { Outcome } from "./log.js";
import type { Keyring } from "./rootKey.js";

export interface PanelDependencies {
  pool: Queryable;
  keyring: Keyring;
  panelBase?: string;
}

export type OriginAdmission = { installationID: string | undefined } | { refused: Outcome };

/*
 * Decides on the origin a browser request came from. An origin of the panel
 * host is admitted only for its own installation, while that one is active,
 * bound to this Assistant and on a site the Assistant still allows. Any other origin follows the Assistant's allowed origins. A request
 * without an origin comes from no browser page and is left to the caller's
 * other checks, except with a token of an installation.
 */
export async function admitOrigin(dependencies: PanelDependencies, assistant: StoredAssistant, origin: string | undefined): Promise<OriginAdmission> {
  if (origin === undefined) {
    return { installationID: undefined };
  }
  if (dependencies.panelBase !== undefined && isPanelOrigin(dependencies.panelBase, origin)) {
    const installation = await readPanelInstallation(dependencies.pool, dependencies.keyring, { panelOrigin: origin });
    if (!installation?.active || installation.assistantID !== assistant.assistantID || !assistant.document.allowedOrigins.includes(installation.siteOrigin)) {
      return { refused: "installationUnavailable" };
    }
    return { installationID: installation.installationID };
  }
  if (!assistant.document.allowedOrigins.includes(origin)) {
    return { refused: "originNotAllowed" };
  }
  return { installationID: undefined };
}
