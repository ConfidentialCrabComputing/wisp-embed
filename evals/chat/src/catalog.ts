import { customActions, directToolNames, entities, optional, required } from "./catalogData.js";
import type { EntitySpec, FieldSpec } from "./catalogData.js";
import type { Action, Effect, ObjectSchema, PropertySchema, Shape, ToolDefinition } from "./types.js";

export const findActionsToolName = "findActions";
export const runActionToolName = "runAction";
const searchLimit = 12;
const confirmationNote = " Changes are shown to the End User on a confirmation card and happen only if they confirm.";

function toSchema(fields: Record<string, FieldSpec>): ObjectSchema {
  const properties: Record<string, PropertySchema> = {};
  const requiredNames: string[] = [];
  for (const [name, spec] of Object.entries(fields)) {
    const property: PropertySchema = { type: spec.type, description: spec.description };
    if (spec.enum) {
      property.enum = spec.enum;
    }
    properties[name] = property;
    if (spec.required) {
      requiredNames.push(name);
    }
  }
  return { type: "object", properties, required: requiredNames, additionalProperties: false };
}

function asOptional(fields: Record<string, FieldSpec>): Record<string, FieldSpec> {
  const copy: Record<string, FieldSpec> = {};
  for (const [name, spec] of Object.entries(fields)) {
    copy[name] = { ...spec, required: false };
  }
  return copy;
}

function withArticle(noun: string): string {
  if (/^[aeiou]/i.test(noun)) {
    return `an ${noun}`;
  }
  return `a ${noun}`;
}

function action(actionID: string, title: string, description: string, effect: Effect, fields: Record<string, FieldSpec>): Action {
  const result: Action = { actionID, title, description, effect, parameters: toSchema(fields) };
  const toolName = directToolNames[actionID];
  if (toolName) {
    result.toolName = toolName;
  }
  return result;
}

function standardActions(spec: EntitySpec): Action[] {
  const identifierField = `${spec.key.slice(0, -1)}ID`;
  const identity = { [identifierField]: required.text(`ID of the ${spec.singular}`) };
  const listFields: Record<string, FieldSpec> = { limit: optional.integer("Maximum number of results"), query: optional.text("Free-text search") };
  if (spec.fields.customerID) {
    listFields.customerID = optional.text("Only this customer");
  }
  const one = withArticle(spec.singular);
  return [
    action(`${spec.key}.list`, `List ${spec.plural}`, `Returns ${spec.plural}, newest first.`, "read", listFields),
    action(`${spec.key}.get`, `Get ${one}`, `Returns one ${spec.singular}.`, "read", identity),
    action(`${spec.key}.create`, `Create ${one}`, `Creates ${one}.`, "write", spec.fields),
    action(`${spec.key}.update`, `Update ${one}`, `Changes fields of ${one}.`, "write", { ...identity, ...asOptional(spec.fields) }),
    action(`${spec.key}.delete`, `Delete ${one}`, `Deletes ${one}.`, "write", identity),
  ];
}

function buildCatalog(): Action[] {
  const standard = entities.flatMap(standardActions);
  const extra = customActions.map((spec) => action(spec.actionID, spec.title, spec.description, spec.effect, spec.fields));
  return [...standard, ...extra];
}

export const catalog: Action[] = buildCatalog();
const byActionID = new Map(catalog.map((entry) => [entry.actionID, entry]));
const byToolName = new Map(catalog.filter((entry) => entry.toolName).map((entry) => [entry.toolName, entry]));

export function actionByID(actionID: string): Action | undefined {
  return byActionID.get(actionID);
}

export function actionByToolName(toolName: string): Action | undefined {
  return byToolName.get(toolName);
}

function tokens(text: string): Set<string> {
  const words = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);
  return new Set(words.map((word) => word.replace(/(?<=\w{3})s$/, "")));
}

interface SearchEntry {
  entry: Action;
  weighted: [Set<string>, number][];
  specificity: number;
}

const searchIndex: SearchEntry[] = catalog.map((entry) => {
  const identifierTokens = tokens(entry.actionID);
  const parameterNames = Object.keys(entry.parameters.properties).join(" ");
  return {
    entry,
    weighted: [
      [identifierTokens, 3],
      [tokens(entry.title), 2],
      [tokens(`${entry.description} ${parameterNames}`), 1],
    ],
    specificity: identifierTokens.size,
  };
});

function score(item: SearchEntry, queryTokens: Set<string>): number {
  let total = 0;
  for (const token of queryTokens) {
    const weights = item.weighted.filter(([set]) => set.has(token)).map(([, weight]) => weight);
    total += Math.max(0, ...weights);
  }
  return total;
}

export function findActions(query: string): Action[] {
  const queryTokens = tokens(query);
  return searchIndex
    .map((item) => ({ item, score: score(item, queryTokens) }))
    .filter((ranked) => ranked.score > 0)
    .sort((left, right) => right.score - left.score || left.item.specificity - right.item.specificity || left.item.entry.actionID.localeCompare(right.item.entry.actionID))
    .slice(0, searchLimit)
    .map((ranked) => ranked.item.entry);
}

function routerTools(): ToolDefinition[] {
  return [
    {
      name: findActionsToolName,
      description: `Finds dashboard actions matching a query and returns up to ${searchLimit} of them with their parameters. Use it before runAction.`,
      parameters: toSchema({ query: required.text("What the End User wants to do, as English keywords") }),
    },
    {
      name: runActionToolName,
      description: `Runs one dashboard action found with findActions, with arguments matching that action's parameters.${confirmationNote}`,
      parameters: {
        type: "object",
        properties: {
          actionID: { type: "string", description: "The actionID returned by findActions" },
          arguments: { type: "object", properties: {}, required: [], additionalProperties: true, description: "Arguments for the action" },
        },
        required: ["actionID", "arguments"],
        additionalProperties: false,
      },
    },
  ];
}

function directTools(): ToolDefinition[] {
  return catalog.flatMap((entry) => {
    if (!entry.toolName) {
      return [];
    }
    let description = `${entry.title}. ${entry.description}`;
    if (entry.effect === "write") {
      description += confirmationNote;
    }
    return [{ name: entry.toolName, description, parameters: entry.parameters }];
  });
}

export function toolsFor(shape: Shape): ToolDefinition[] {
  if (shape === "router") {
    return routerTools();
  }
  return directTools();
}
