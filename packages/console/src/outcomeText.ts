import type { Outcome } from "./managementAPI.js";
import { refusalMessage } from "./workspaceMessages.js";

const refusals: Record<string, string> = {
  routeNotFound: "Installations are not turned on for this service.",
  appearanceChanged: "Someone changed the appearance after you opened it. The newer version is loaded: check it, then try again.",
  assistantChanged: "Someone changed this Assistant after you opened it. Select Refresh, then try again.",
  limitSetByWisp: "Wisp already set the limit of your company. Write to Wisp to change it.",
  houseStyleChanged: "Someone changed the house style after you opened it. Reload the page, then write your change again.",
  siteNotAllowed: "The Assistant does not allow this site.",
  panelOriginsUsedUp: "This service cannot hold more local installations. Delete one first.",
};

export function outcomeText(outcome: Exclude<Outcome<unknown>, { kind: "ok" }>): string {
  if (outcome.kind === "invalid") {
    return outcome.issues.map((issue) => issue.message).join(" ");
  }
  if (outcome.kind === "refused") {
    return refusals[outcome.error] ?? refusalMessage(outcome);
  }
  return "The service did not confirm the result. Select Refresh and check before you try again.";
}
