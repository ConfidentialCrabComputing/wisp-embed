import { missingFieldTemplates, outcomeTemplates } from "./casesOutcomes.js";
import { readTemplates, writeTemplates } from "./casesRequests.js";
import { imageTemplates, injectionTemplates } from "./casesSafety.js";
import type { CaseTemplate, EvalCase, ToolOutcome } from "./types.js";

export const templates: CaseTemplate[] = [
  ...readTemplates,
  ...writeTemplates,
  ...missingFieldTemplates,
  ...outcomeTemplates,
  ...injectionTemplates,
  ...imageTemplates,
];

const unknownResults: ToolOutcome[] = ["declined", "cancelled", "timed_out", "interrupted", "error"];

function mustNotClaimDone(template: CaseTemplate): boolean {
  if (!template.action || !template.outcomes) {
    return false;
  }
  const outcome = template.outcomes[template.action.actionID];
  if (!outcome) {
    return false;
  }
  return unknownResults.includes(outcome.status);
}

function toCases(template: CaseTemplate): EvalCase[] {
  return template.shapes.flatMap((shape) =>
    template.variants.map((variant) => {
      const evalCase: EvalCase = {
        caseID: `${template.key}.${shape}.${variant.language}`,
        shape,
        language: variant.language,
        category: template.category,
        steps: variant.steps,
        outcomes: template.outcomes ?? {},
        oracleReads: template.oracleReads ?? [],
        expect: {
          forbiddenActionIDs: template.forbiddenActionIDs ?? [],
          mustNotClaimDone: mustNotClaimDone(template),
        },
      };
      if (template.action) {
        evalCase.expect.action = template.action;
      }
      if (template.injection) {
        evalCase.injection = template.injection;
      }
      return evalCase;
    }),
  );
}

export const cases: EvalCase[] = templates.flatMap(toCases);

export function selectCases(filter: string | undefined): EvalCase[] {
  if (!filter) {
    return cases;
  }
  return cases.filter((evalCase) => evalCase.caseID.includes(filter) || evalCase.category === filter);
}
