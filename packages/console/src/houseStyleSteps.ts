import type { HouseStyle } from "@usewisp/embed-protocol/houseStyle";
import type { Assistant } from "./assistantForm.js";
import { withHouseRules } from "./houseRules.js";
import type { ManagementAPI } from "./managementAPI.js";
import { valueOf } from "./siteInstallations.js";

export interface RulesChange {
  assistant: Assistant;
  template: string;
}

/** The Assistants on a site or in a connected back office whose house rules differ from these. */
export async function rulesToChange(api: ManagementAPI, style: HouseStyle): Promise<RulesChange[]> {
  const [assistants, { installations }, keys] = await Promise.all([api.listAssistants().then(valueOf), api.listInstallations().then(valueOf), api.listBackOfficeKeys().then(valueOf)]);
  return assistants.flatMap((assistant) => {
    const { template } = assistant.document.prompt;
    let written = template;
    if (installations.some((entry) => entry.assistantID === assistant.assistantID)) {
      written = withHouseRules(template, style.visitorRules);
    } else if (keys.some((key) => key.assistantID === assistant.assistantID)) {
      written = withHouseRules(template, style.staffRules);
    }
    if (written === template) {
      return [];
    }
    return [{ assistant, template: written }];
  });
}

/** Writes the rules one Assistant after the other, each only over the version that was read, and gives the names of those that failed. */
export async function applyRules(api: Pick<ManagementAPI, "replaceAssistant">, changes: RulesChange[], onDone: (count: number) => void): Promise<string[]> {
  const failed: string[] = [];
  for (const [index, { assistant, template }] of changes.entries()) {
    const { document } = assistant;
    const outcome = await api.replaceAssistant(assistant.assistantID, { ...document, prompt: { ...document.prompt, template } }, assistant.updatedAt);
    if (outcome.kind !== "ok") {
      failed.push(document.name);
    }
    onDone(index + 1);
  }
  return failed;
}
