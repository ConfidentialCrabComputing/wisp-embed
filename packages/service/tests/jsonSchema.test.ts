import { describe, expect, it } from "vitest";
import { argumentsCheck, compiles, isJSONSchema, patternBudget, violationsOf } from "../src/jsonSchema.js";

describe("checking arguments against a tool's parameters", () => {
  it("reports the first violation as a JSON pointer and a message of at most 300 UTF-16 units of whole characters", () => {
    const schema = { type: "object", properties: { currency: { type: "string", enum: ["EUR", "USD"] }, amount: { type: "number" } }, required: ["currency"], additionalProperties: false };
    expect(violationsOf(schema, { currency: "EUR", amount: 3 })).toEqual([]);
    expect(violationsOf(schema, { currency: "GBP", amount: "3", extra: true })).toEqual(["/ must NOT have additional properties: extra"]);
    expect(violationsOf(schema, { currency: "GBP" })).toEqual(["/currency must be equal to one of the allowed values"]);
    const required = Array.from({ length: 200 }, (_unused, index) => `p${index}`);
    const started = performance.now();
    expect(violationsOf({ type: "object", properties: { a: { type: "array", items: { type: "object", required } } } }, { a: Array.from({ length: 100_000 }, () => ({})) })).toEqual(["/a/0 must have required property 'p0'"]);
    expect(performance.now() - started).toBeLessThan(5_000);
    const strict = { type: "object", additionalProperties: false };
    const [long = ""] = violationsOf(strict, { [`x${"😀".repeat(400)}`]: 1 }) ?? [];
    expect([long.length <= 300, long.length > 290, long.endsWith("😀")]).toEqual([true, true, true]);
  });

  it("keeps every check apart, so an Organization's $id, nested or the meta-schema's own, never reaches another check", () => {
    const balance = { $id: "https://tools.example/balance", type: "object", required: ["currency"] };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(violationsOf(balance, {})).toEqual(["/ must have required property 'currency'"]);
    }
    expect(violationsOf({ type: "object", $defs: { child: { $id: "https://tools.example/child", type: "string" } } }, {})).toEqual([]);
    expect(violationsOf({ $id: "https://tools.example/child", type: "object" }, {})).toEqual([]);
    expect(compiles({ $id: "https://json-schema.org/draft/2020-12/schema", type: "object" })).toBe(true);
    expect([isJSONSchema(balance), violationsOf(balance, { currency: "EUR" })]).toEqual([true, []]);
  });

  it("runs patterns on RE2 in linear time, and refuses what RE2 cannot run or an asynchronous schema", () => {
    const trap = { type: "object", properties: { name: { type: "string", pattern: "^(a+)+$" } } };
    const started = performance.now();
    expect(violationsOf(trap, { name: `${"a".repeat(100_000)}!` })).toEqual(['/name must match pattern "^(a+)+$"']);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(compiles({ type: "object", properties: { a: { type: "string", pattern: "(a)\\1" } } })).toBe(false);
    expect(compiles({ type: "object", properties: { a: { type: "string", pattern: "a(?=b)" } } })).toBe(false);
    expect(compiles({ $async: true, type: "object", required: ["currency"] })).toBe(false);
    expect(violationsOf({ $async: true, type: "object" }, {})).toBeUndefined();
  });

  it("refuses patterns whose compiled RE2 programs outgrow the budget, and compiles nothing once it is spent", () => {
    const withPattern = (pattern: string) => ({ type: "object", properties: { a: { type: "string", pattern } } });
    expect(compiles(withPattern("^[A-Z]{3}$"))).toBe(true);
    expect(compiles(withPattern(`(${"a".repeat(500)}){0,1000}`))).toBe(false);
    expect(compiles(withPattern("\\p{L}{0,1000}".repeat(26)))).toBe(false);
    const budget = patternBudget();
    const half = withPattern("\\p{L}{0,1000}".repeat(15));
    expect(compiles(half, budget)).toBe(true);
    expect(compiles(half, budget)).toBe(false);
    const started = performance.now();
    for (let tries = 0; tries < 50; tries += 1) {
      expect(compiles(withPattern(`(${"a".repeat(500)}){0,1000}`), budget)).toBe(false);
    }
    expect(performance.now() - started).toBeLessThan(500);
    const refusedFirst = patternBudget();
    const tooLarge = withPattern(`(${"\\p{L}".repeat(1500)}){1000}`);
    const refusedStarted = performance.now();
    for (let tries = 0; tries < 50; tries += 1) {
      expect(compiles(tooLarge, refusedFirst)).toBe(false);
    }
    expect(performance.now() - refusedStarted).toBeLessThan(500);
  });

  it("runs only a bounded subset: no reference or dynamic anchor keyword, no uniqueItems, contains or patternProperties, wherever they stand as keywords", () => {
    const branches = Array.from({ length: 150 }, (_unused, index) => ({ required: [`p${index}`] }));
    const refusedKeywords = [
      { $ref: "#" },
      { $ref: "#/$defs/x" },
      { $dynamicRef: "#x" },
      { $recursiveRef: "#" },
      { type: "object", $dynamicAnchor: "a" },
      { type: "object", $recursiveAnchor: true },
      { type: "array", uniqueItems: true },
      { type: "array", contains: { anyOf: branches } },
      { type: "object", patternProperties: { ".": { anyOf: [{ type: "null" }] } } },
      { type: "object", unevaluatedProperties: false },
      { const: { valueOf: 1 } },
      { enum: ["EUR", ["USD"]] },
    ];
    for (const unsupported of refusedKeywords) {
      expect(compiles({ type: "object", $defs: { x: { type: "string" } }, properties: { a: unsupported } }), JSON.stringify(unsupported)).toBe(false);
    }
    expect(compiles({ type: "object", properties: { a: { allOf: [{ $ref: "#" }, { $ref: "#" }] } } })).toBe(false);
    const named = { type: "object", properties: { uniqueItems: { type: "boolean" }, $ref: { type: "string" } }, default: { $ref: "x" }, required: ["uniqueItems"] };
    expect(violationsOf(named, { uniqueItems: true, $ref: "s" })).toEqual([]);
  });

  it("reads only the arguments' own properties, and compares const and enum as scalars", () => {
    expect(violationsOf({ type: "object", required: ["toString"] }, {})).toEqual(["/ must have required property 'toString'"]);
    expect(violationsOf({ type: "object", properties: { constructor: { type: "string" } } }, {})).toEqual([]);
    const scalars = { type: "object", properties: { mode: { const: "test" }, level: { enum: [null, 0, "high"] }, const: { type: "string" } } };
    expect(violationsOf(scalars, { mode: "test", level: -0, const: "named const" })).toEqual([]);
    expect(violationsOf(scalars, { mode: "live" })).toEqual(["/mode must be equal to constant"]);
    expect(violationsOf(scalars, { level: { valueOf: 1 } })).toEqual(["/level must be equal to one of the allowed values"]);
  });

  it("compiles once into a check reused for every call of the tool, with no check for a schema outside the subset", () => {
    const check = argumentsCheck({ type: "object", properties: { amount: { type: "number", minimum: 1 } } });
    expect([check?.({ amount: 2 }), check?.({ amount: 0 }), check?.({ amount: 3 })]).toEqual([[], ["/amount must be >= 1"], []]);
    expect(argumentsCheck({ type: "object", properties: { a: { $ref: "#" } } })).toBeUndefined();
  });

  it("gives the alternatives of a failing anyOf together, at most 10", () => {
    expect(violationsOf({ type: "object", anyOf: [{ required: ["a"] }, { required: ["b"] }] }, {})).toEqual(["/ must have required property 'a'", "/ must have required property 'b'", "/ must match a schema in anyOf"]);
    const branches = Array.from({ length: 20 }, (_unused, index) => ({ required: [`p${index}`] }));
    expect(violationsOf({ type: "object", anyOf: branches }, {})).toHaveLength(10);
  });

  it("answers undefined for a schema that does not compile, and tells a valid schema from an invalid one", () => {
    expect(violationsOf({ type: "object", properties: { a: { $ref: "#/$defs/missing" } } }, {})).toBeUndefined();
    expect(isJSONSchema({ type: "object", properties: { a: { type: "string" } } })).toBe(true);
    expect(isJSONSchema({ type: "object", properties: { a: { type: "bogus" } } })).toBe(false);
    expect(isJSONSchema({ type: "object", $schema: "https://example.com/dialect" })).toBe(false);
  });
});
