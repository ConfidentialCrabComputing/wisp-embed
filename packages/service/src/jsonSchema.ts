import { maxViolationLength, maxViolations } from "@usewisp/embed-protocol/turn";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv/dist/2020.js";
import { RE2JS } from "re2js";

interface Validator {
  (value: unknown): unknown;
  $async?: boolean;
  errors?: ErrorObject[] | null;
}

const unsupportedKeywords = ["$ref", "$dynamicRef", "$recursiveRef", "$dynamicAnchor", "$recursiveAnchor", "uniqueItems", "contains", "patternProperties", "unevaluatedProperties"];

type Scalar = string | number | boolean | null;

export type ArgumentsCheck = (value: unknown) => string[] | undefined;

export interface PatternBudget {
  instructionsLeft: number;
}

export const maxPatternInstructions = 50_000;

export const unsupportedSchemaFeatures = [...unsupportedKeywords, "$async", "an object or array in const or enum", "a pattern outside RE2 syntax (backreferences, lookarounds, \\u escapes)", `patterns compiling to more than ${maxPatternInstructions} RE2 instructions across the Assistant's tools`];

export function patternBudget(): PatternBudget {
  return { instructionsLeft: maxPatternInstructions };
}

/*
 * Compiles a pattern on RE2 and charges its program size to budget. A counted
 * repetition copies what it repeats, so a short pattern can compile to a large
 * program; a pattern RE2 refuses spends the budget too, and once it is spent
 * no further pattern is compiled.
 */
function linearRegExp(budget: PatternBudget) {
  const compile = (pattern: string) => {
    if (budget.instructionsLeft <= 0) {
      throw new Error("The pattern budget is spent");
    }
    let compiled: RE2JS;
    try {
      compiled = RE2JS.compile(pattern);
    } catch (error) {
      budget.instructionsLeft = 0;
      throw error;
    }
    budget.instructionsLeft -= compiled.programSize();
    if (budget.instructionsLeft < 0) {
      throw new Error("The pattern budget is spent");
    }
    return compiled;
  };
  return Object.assign(compile, { code: 'require("re2js").RE2JS.compile' });
}

const metaSchemaChecker = new Ajv2020({ strict: false, validateFormats: false });

function refused(keyword: string): () => never {
  return () => {
    throw new Error(`${keyword} is not supported`);
  };
}

function isScalar(value: unknown): value is Scalar {
  return value === null || typeof value !== "object";
}

function constant(expected: unknown): (data: unknown) => boolean {
  if (!isScalar(expected)) {
    throw new Error("An object or array in const is not supported");
  }
  return (data) => data === expected;
}

function oneOfValues(allowed: unknown): (data: unknown) => boolean {
  if (!Array.isArray(allowed) || !allowed.every(isScalar)) {
    throw new Error("An object or array in enum is not supported");
  }
  return (data) => allowed.some((value) => value === data);
}

function createValidatorAjv(budget: PatternBudget): Ajv2020 {
  const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: false, ownProperties: true, meta: false, validateSchema: false, code: { regExp: linearRegExp(budget) } });
  for (const keyword of [...unsupportedKeywords, "const", "enum"]) {
    ajv.removeKeyword(keyword);
  }
  for (const keyword of unsupportedKeywords) {
    ajv.addKeyword({ keyword, compile: refused(keyword) });
  }
  ajv.addKeyword({ keyword: "const", compile: constant, error: { message: "must be equal to constant" } });
  ajv.addKeyword({ keyword: "enum", compile: oneOfValues, error: { message: "must be equal to one of the allowed values" } });
  return ajv;
}

function truncated(text: string): string {
  let kept = "";
  for (const character of text) {
    if (kept.length + character.length > maxViolationLength) {
      break;
    }
    kept += character;
  }
  return kept;
}

function describe(error: ErrorObject): string {
  let text = `${error.instancePath || "/"} ${error.message ?? "is invalid"}`;
  const property: unknown = error.params.additionalProperty;
  if (typeof property === "string") {
    text = `${text}: ${property}`;
  }
  return truncated(text);
}

export function isJSONSchema(schema: object): boolean {
  try {
    return metaSchemaChecker.validateSchema(schema) === true;
  } catch {
    return false;
  }
}

/*
 * Compiles schema into a check of arguments, with an Ajv instance of its own,
 * so an Organization's $id never reaches another schema. Only a bounded subset
 * runs: no reference or dynamic anchor keyword, no uniqueItems, contains,
 * patternProperties or unevaluatedProperties, and const and enum hold scalars
 * only, compared without Ajv's object equality; so compiling, evaluating and
 * collecting errors stay roughly proportional to the schema and the value, and
 * patterns run on RE2, in linear time, compiled within budget. Ajv stops at the first failing keyword,
 * with the alternatives of an anyOf or oneOf. The check returns at most the
 * first violations, each a JSON pointer and Ajv's message bounded as the
 * protocol requires, or undefined when it fails while checking; there is no
 * check when the schema falls outside that subset or is asynchronous.
 */
export function argumentsCheck(schema: object, budget = patternBudget()): ArgumentsCheck | undefined {
  let validate: Validator;
  try {
    validate = createValidatorAjv(budget).compile(schema);
  } catch {
    return undefined;
  }
  if (validate.$async) {
    return undefined;
  }
  return (value) => {
    try {
      validate(value);
      return (validate.errors ?? []).slice(0, maxViolations).map(describe);
    } catch {
      return undefined;
    }
  };
}

export function violationsOf(schema: object, value: unknown): string[] | undefined {
  return argumentsCheck(schema)?.(value);
}

export function compiles(schema: object, budget = patternBudget()): boolean {
  return argumentsCheck(schema, budget)?.({}) !== undefined;
}
