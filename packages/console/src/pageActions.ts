import { pageRules } from "@wisp-embed/widget/pageTools";
import { toolDraft } from "./assistantForm.js";
import type { Draft } from "./assistantForm.js";
import { pageClientTools } from "./installPreset.js";

const names = new Set(pageClientTools.map((tool) => tool.name));

export function actsOnPage(draft: Draft): boolean {
  return draft.clientTools.some((tool) => names.has(tool.name));
}

/** The same draft without the Client Tools of the script and their rules. Its own tools and text stay. */
export function withoutPageActions(draft: Draft): Draft {
  return {
    ...draft,
    template: draft.template.replace(pageRules, "").trimEnd(),
    clientTools: draft.clientTools.filter((tool) => !names.has(tool.name)),
  };
}

/** The same draft with these tools and rules. When that only takes back an edit, the saved ones return as they were. */
export function withPageActions(draft: Draft, saved: Draft): Draft {
  const own = withoutPageActions(draft);
  const { template, clientTools } = saved;
  if (actsOnPage(saved) && JSON.stringify(own) === JSON.stringify(withoutPageActions({ ...draft, template, clientTools }))) {
    return { ...draft, template, clientTools };
  }
  return { ...own, template: `${own.template}\n\n${pageRules}`, clientTools: [...own.clientTools, ...pageClientTools.map(toolDraft)] };
}
