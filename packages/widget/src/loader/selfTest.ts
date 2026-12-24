export type Stage = "script" | "panel" | "service";

const labels: Record<Stage, string> = { script: "Script loaded", panel: "Panel allowed on this site", service: "Assistant reachable" };
const hints: Record<string, string> = {
  timeout: "The panel was blocked. Check frame-src in your CSP, that this address is the installation's site, and that the installation is published and enabled.",
  version: "The script and the panel have different versions. Reload the page, or copy the snippet again.",
  target: "The element of data-target is not on this page.",
  installationUnavailable: "This installation is disabled, or its site is no longer allowed.",
  publicAccessOff: "Public access of the Assistant is suspended.",
  organizationPendingApproval: "Wisp has not approved the Organization yet.",
};

export interface SelfTest {
  report: (stage: Stage, ok: boolean, code?: string) => void;
}

/*
 * The visible check a Member runs on the installed page by adding
 * #wisp-check to its address. Its results stay on the page: nothing is sent.
 */
export function createSelfTest(root: HTMLElement, installationID: string): SelfTest {
  const box = document.createElement("section");
  box.className = "check";
  box.setAttribute("role", "status");
  const title = document.createElement("b");
  title.textContent = "Wisp installation check";
  const list = document.createElement("ol");
  const hint = document.createElement("div");
  const code = document.createElement("code");
  const results = {} as Record<Stage, HTMLSpanElement>;
  for (const stage of Object.keys(labels) as Stage[]) {
    const row = document.createElement("li");
    const result = document.createElement("span");
    result.textContent = "Waiting";
    row.append(labels[stage], result);
    list.append(row);
    results[stage] = result;
  }
  box.append(title, list, hint, code);
  root.append(box);
  return {
    report: (stage, ok, reason = "") => {
      results[stage].textContent = "Passed";
      results[stage].className = "";
      if (!ok) {
        results[stage].textContent = "Failed";
        results[stage].className = "failed";
        hint.textContent = hints[reason] ?? "Open the assistant again, or send the support code to Wisp.";
        code.textContent = `Support code: ${installationID.slice(0, 8)}-${stage}-${reason || "unknown"}`;
      }
    },
  };
}
