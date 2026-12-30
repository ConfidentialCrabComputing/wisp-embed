import { describe, expect, it } from "vitest";
import { accessIssues, documentSchemaFor, storedDocumentSchema } from "../src/assistantDocument.js";
import { unsupportedSchemaFeatures } from "../src/jsonSchema.js";
import { loadCatalogue } from "../src/catalogue.js";
import { publicDocument, testDocument } from "./helpers/api.js";
import { fixtureCataloguePath } from "./helpers/stack.js";

const catalogue = loadCatalogue(fixtureCataloguePath);
const schema = documentSchemaFor(catalogue, "create");
const replaceSchema = documentSchemaFor(catalogue, "replace");

function issuesOf(document: Record<string, unknown>): string[] {
  const parsed = schema.safeParse(document);
  if (parsed.success) {
    return [];
  }
  return parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

function withPrompt(template: string, variables: string[]): Record<string, unknown> {
  return testDocument({ prompt: { template, variables } });
}

describe("the access mode", () => {
  it("reads a stored document without one as endUser, and leaves it out of a new document for the route to fill", () => {
    const stored = { ...testDocument(), model: catalogue.defaultModel.modelID };
    expect(storedDocumentSchema.parse(stored).access).toBe("endUser");
    expect(storedDocumentSchema.parse({ ...publicDocument(), model: catalogue.defaultModel.modelID })).toMatchObject({ access: "noBackend", publicAccess: true });
    expect("access" in schema.parse(testDocument())).toBe(false);
  });

  it("accepts a complete Assistant without a backend and names every rule a bare one breaks", () => {
    expect(issuesOf(publicDocument())).toEqual([]);
    expect(issuesOf(testDocument({ access: "noBackend", dictation: true, allowedOrigins: [] })).map((issue) => issue.split(":")[0])).toEqual([
      "publicAccess",
      "limits.tokensPerDay",
      "limits.tokensPerMonth",
      "limits.concurrentTurns",
      "allowedOrigins",
      "prompt.variables",
      "limits.dictationSecondsPerDay",
      "limits.attachmentBytesPerDay",
      "limits.concurrentDocumentReads",
    ]);
    expect(issuesOf(publicDocument({ publicAccess: false }))).toEqual([]);
  });

  it("takes images or documents without a backend only under a daily attachment budget, and documents only under a cap on concurrent reads", () => {
    const caps = { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 50_000_000, tokensPerMonth: 500_000_000, concurrentTurns: 20 };
    const withLimits = (limits: Record<string, number>) => issuesOf(publicDocument({ limits: { ...caps, ...limits } }));
    expect(withLimits({ imagesPerMessage: 2, documentsPerMessage: 0 })).toEqual(["limits.attachmentBytesPerDay: An Assistant without a backend needs limits.attachmentBytesPerDay to take images or documents; for text only, set limits.imagesPerMessage and limits.documentsPerMessage to 0"]);
    expect(withLimits({ imagesPerMessage: 2, documentsPerMessage: 0, attachmentBytesPerDay: 100_000_000 })).toEqual([]);
    expect(withLimits({ imagesPerMessage: 0, documentsPerMessage: 2, attachmentBytesPerDay: 100_000_000 })).toEqual(["limits.concurrentDocumentReads: An Assistant without a backend needs limits.concurrentDocumentReads to take documents; without documents, set limits.documentsPerMessage to 0"]);
    expect(withLimits({ imagesPerMessage: 2, documentsPerMessage: 2, attachmentBytesPerDay: 100_000_000, concurrentDocumentReads: 2 })).toEqual([]);
  });

  it("takes dictation without a backend only under a daily allowance of seconds, bounded, and keeps it optional with a backend", () => {
    const caps = { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 50_000_000, tokensPerMonth: 500_000_000, concurrentTurns: 20, imagesPerMessage: 0, documentsPerMessage: 0 };
    expect(issuesOf(publicDocument({ dictation: true, realtimeDictation: true }))).toEqual(["limits.dictationSecondsPerDay: An Assistant without a backend needs limits.dictationSecondsPerDay to take dictation; for text only, turn dictation off"]);
    expect(issuesOf(publicDocument({ dictation: true, realtimeDictation: true, limits: { ...caps, dictationSecondsPerDay: 600 } }))).toEqual([]);
    expect(issuesOf(publicDocument({ limits: { ...caps, dictationSecondsPerDay: 86_401 } })).map((issue) => issue.split(":")[0])).toEqual(["limits.dictationSecondsPerDay"]);
    expect(issuesOf(testDocument({ dictation: true }))).toEqual([]);
  });

  it("bounds the attachment limits, and keeps them optional with a backend", () => {
    const limits = (extra: Record<string, number>) => ({ tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, ...extra });
    expect(issuesOf(testDocument({ limits: limits({}) }))).toEqual([]);
    expect(issuesOf(testDocument({ limits: limits({ attachmentBytesPerDay: 10 * 1024 ** 3, concurrentDocumentReads: 5 }) }))).toEqual([]);
    expect(issuesOf(testDocument({ limits: limits({ attachmentBytesPerDay: 10 * 1024 ** 3 + 1, concurrentDocumentReads: 6 }) })).map((issue) => issue.split(":")[0])).toEqual(["limits.attachmentBytesPerDay", "limits.concurrentDocumentReads"]);
    expect(issuesOf(testDocument({ limits: limits({ attachmentBytesPerDay: 0, concurrentDocumentReads: 0 }) })).map((issue) => issue.split(":")[0])).toEqual(["limits.attachmentBytesPerDay", "limits.concurrentDocumentReads"]);
  });

  it("keeps publicAccess to Assistants without a backend", () => {
    expect(issuesOf(testDocument({ publicAccess: false }))).toEqual(["publicAccess: publicAccess is set only on an Assistant without a backend"]);
    expect(accessIssues({ ...storedDocumentSchema.parse({ ...testDocument(), model: "fake-model" }), publicAccess: true })).toHaveLength(1);
  });

  it("gives an Assistant with a backend and a Browser Key the rules of a backend: Prompt Variables and no public access switch", () => {
    expect(issuesOf(testDocument({ access: "browserKey" }))).toEqual([]);
    expect(issuesOf(testDocument({ access: "browserKey", publicAccess: true }))).toEqual(["publicAccess: publicAccess is set only on an Assistant without a backend"]);
    expect(storedDocumentSchema.parse({ ...testDocument({ access: "browserKey" }), model: "fake-model" }).access).toBe("browserKey");
  });

  it("leaves the rules of a replacement to the route, which knows the stored mode", () => {
    expect(replaceSchema.safeParse(testDocument({ access: "noBackend" })).success).toBe(true);
    expect(replaceSchema.safeParse(testDocument({ access: "wallet" })).success).toBe(false);
  });
});

describe("the Assistant document", () => {
  it("accepts a complete document and fills the image limits and the Client Tools with their defaults", () => {
    expect(schema.parse(testDocument())).toEqual({
      ...testDocument(),
      limits: { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, imageBytes: 2 * 1024 * 1024, imagesPerMessage: 5, documentBytes: 10 * 1024 * 1024, documentsPerMessage: 5 },
      clientTools: [],
      realtimeDictation: false,
      cancelOnDisconnect: false,
    });
  });

  it("keeps realtime dictation off by default and accepts it only with dictation on, in a new document and in a stored one", () => {
    expect(issuesOf(testDocument({ dictation: true, realtimeDictation: true }))).toEqual([]);
    expect(issuesOf(testDocument({ dictation: false, realtimeDictation: true }))).toEqual(["realtimeDictation: Realtime dictation needs dictation on"]);
    const stored = { ...testDocument({ dictation: true }), model: catalogue.defaultModel.modelID, retentionMinutes: 60 };
    expect(storedDocumentSchema.parse(stored).realtimeDictation).toBe(false);
    expect(storedDocumentSchema.safeParse({ ...stored, dictation: false, realtimeDictation: true }).success).toBe(false);
  });

  it("refuses image limits whose images cannot all fit in one request", () => {
    const withLimits = (imageBytes: number, imagesPerMessage: number) => testDocument({ limits: { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, imageBytes, imagesPerMessage } });
    expect(issuesOf(withLimits(10_485_760, 2))).toEqual(["limits.imagesPerMessage: With imageBytes 10485760, a message carries at most 1 images"]);
    expect(issuesOf(withLimits(2_097_152, 6))).toEqual(["limits.imagesPerMessage: With imageBytes 2097152, a message carries at most 5 images"]);
    expect(issuesOf(withLimits(10_485_760, 1))).toEqual([]);
    expect(issuesOf(withLimits(2_097_152, 5))).toEqual([]);
    expect(issuesOf(withLimits(10_485_760, 0))).toEqual([]);
  });

  it("refuses unknown fields, missing fields and a model other than the configured one", () => {
    expect(issuesOf(testDocument({ knowledgeBase: [] }))).toEqual([': Unrecognized key: "knowledgeBase"']);
    const { dictation: _dictation, ...withoutDictation } = testDocument();
    expect(issuesOf(withoutDictation)).toEqual(["dictation: Invalid input: expected boolean, received undefined"]);
    expect(issuesOf(testDocument({ model: "other-model" }))).toEqual(["model: The model is not in the catalogue"]);
  });

  it("stores the default model when a new document names none, and requires a model on replace", () => {
    const { model: _model, ...withoutModel } = testDocument();
    expect(schema.parse(withoutModel).model).toBe("fake-model");
    expect(schema.parse(testDocument({ model: "fake-other" })).model).toBe("fake-other");
    expect(replaceSchema.safeParse(withoutModel).error?.issues.map((issue) => issue.message)).toEqual(["The model is required when replacing an Assistant"]);
    expect(replaceSchema.parse(testDocument({ model: "fake-other" })).model).toBe("fake-other");
  });

  it("requires declared variables and template slots to match exactly", () => {
    expect(issuesOf(withPrompt("Hello {{name}} on {{plan}}", ["name", "plan"]))).toEqual([]);
    expect(issuesOf(withPrompt("Hello {{name}}", []))).toEqual(["prompt.template: The template uses a variable that is not declared"]);
    expect(issuesOf(withPrompt("Hello", ["name"]))).toEqual(["prompt.variables: A declared variable does not appear in the template"]);
    expect(issuesOf(withPrompt("Hello {{name}}", ["name", "name"]))).toEqual(["prompt.variables: A variable is declared twice"]);
    expect(issuesOf(withPrompt("Hello {{ name }}", ["name"]))).toContain("prompt.template: A slot is written {{variableName}}");
    expect(issuesOf(withPrompt("Hello {{name", ["name"]))).toContain("prompt.template: A slot is written {{variableName}}");
    for (const template of ["Hi {{{name}}}", "Hi {{{name}}", "Hi {{name}}}", "Hi {{{{name}}}}"]) {
      expect(issuesOf(withPrompt(template, ["name"])), template).toContain("prompt.template: A slot is written {{variableName}}");
    }
    expect(issuesOf(withPrompt('Reply {"a": {"b": 1}} to {{name}}{{plan}}', ["name", "plan"]))).toEqual([]);
    expect(issuesOf(withPrompt("Hi", ["Name"]))).toContain("prompt.variables.0: A variable name is a camelCase word of at most 64 characters");
  });

  it("refuses a NUL character in stored text", () => {
    expect(issuesOf(testDocument({ name: "a\u0000b" }))).toEqual(["name: Text cannot contain a NUL character"]);
    expect(issuesOf(withPrompt("Hi\u0000", []))).toEqual(["prompt.template: Text cannot contain a NUL character"]);
  });

  it("counts the template in UTF-8 bytes", () => {
    expect(issuesOf(withPrompt("a".repeat(32 * 1024), []))).toEqual([]);
    expect(issuesOf(withPrompt("é".repeat(16 * 1024 + 1), []))).toEqual(["prompt.template: The template is longer than 32 KB"]);
  });

  it("bounds the limits and refuses a retention under 15 minutes", () => {
    expect(issuesOf(testDocument({ retentionMinutes: 14 }))).toEqual(["retentionMinutes: Too small: expected number to be >=15"]);
    expect(issuesOf(testDocument({ retentionMinutes: 15.5 }))).toEqual(["retentionMinutes: Invalid input: expected int, received number"]);
    const limits = { tokensPerEndUserPerDay: 0, concurrentTurnsPerEndUser: 101, imageBytes: 11 * 1024 * 1024, imagesPerMessage: -1 };
    expect(issuesOf(testDocument({ limits })).map((issue) => issue.split(":")[0])).toEqual([
      "limits.tokensPerEndUserPerDay",
      "limits.concurrentTurnsPerEndUser",
      "limits.imageBytes",
      "limits.imagesPerMessage",
    ]);
  });

  it("accepts only canonical exact origins, https or loopback http", () => {
    const accepted = ["https://app.example.com", "https://app.example.com:8443", "http://localhost:3000", "http://127.0.0.1:5173", "http://[::1]:8080"];
    expect(issuesOf(testDocument({ allowedOrigins: accepted }))).toEqual([]);
    const refused = [
      "https://app.example.com/",
      "https://App.example.com",
      "https://app.example.com:443",
      "https://app.example.com/path",
      "http://app.example.com",
      "https://*.example.com",
      "null",
      "app.example.com",
    ];
    for (const origin of refused) {
      expect(issuesOf(testDocument({ allowedOrigins: [origin] })), origin).toEqual(["allowedOrigins.0: An origin is written exactly as https://host[:port], or http on localhost"]);
    }
    expect(issuesOf(testDocument({ allowedOrigins: ["https://a.example", "https://a.example"] }))).toEqual(["allowedOrigins: An origin is listed twice"]);
  });

  it("bounds Client Tools: at most 128, schemas of at most 16 KB in a known dialect, and a 30 second default timeout", () => {
    const tool = { name: "getBalance", description: "Reads", parameters: { type: "object" } };
    expect(schema.parse(testDocument({ clientTools: [tool] })).clientTools).toEqual([{ ...tool, timeoutSeconds: 30 }]);
    const many = Array.from({ length: 129 }, (_unused, index) => ({ ...tool, name: `tool${index}` }));
    expect(issuesOf(testDocument({ clientTools: many }))).toEqual(["clientTools: Too big: expected array to have <=128 items"]);
    expect(issuesOf(testDocument({ clientTools: many.slice(0, 128) }))).toEqual([]);
    const large = { ...tool, parameters: { type: "object", description: "x".repeat(16 * 1024), properties: { a: { type: "bogus", $ref: "#" } } } };
    expect(issuesOf(testDocument({ clientTools: [large] }))).toEqual(["clientTools.0.parameters: The parameters are longer than 16 KB"]);
    const notObject = { ...tool, parameters: { type: "array", items: { $ref: "#" } } };
    expect(issuesOf(testDocument({ clientTools: [notObject] }))).toEqual(['clientTools.0.parameters: The parameters are a JSON Schema whose type is "object"']);
    const foreign = { ...tool, parameters: { type: "object", $schema: "https://example.com/dialect" } };
    expect(issuesOf(testDocument({ clientTools: [foreign] }))).toEqual(["clientTools.0.parameters: The parameters are not a valid JSON Schema"]);
    const dangling = { ...tool, parameters: { type: "object", properties: { a: { $ref: "#/$defs/missing" } } } };
    const refused = `clientTools.0.parameters: The parameters use what this service does not check: one of ${unsupportedSchemaFeatures.join(", ")}`;
    expect(refused).toContain("$ref, $dynamicRef, $recursiveRef, $dynamicAnchor, $recursiveAnchor, uniqueItems, contains, patternProperties, unevaluatedProperties, $async");
    expect(issuesOf(testDocument({ clientTools: [dangling] }))).toEqual([refused]);
    const backreference = { ...tool, parameters: { type: "object", properties: { a: { type: "string", pattern: "(a)\\1" } } } };
    expect(issuesOf(testDocument({ clientTools: [backreference] }))).toEqual([refused]);
    expect(issuesOf(testDocument({ clientTools: [{ ...tool, parameters: { $async: true, type: "object" } }] }))).toEqual([refused]);
    const unique = { ...tool, name: "listIDs", parameters: { type: "object", properties: { ids: { type: "array", uniqueItems: true } } } };
    expect(issuesOf(testDocument({ clientTools: [tool, unique] }))).toEqual([refused.replace("clientTools.0", "clientTools.1")]);
    const heavy = (index: number) => ({ ...tool, name: `heavy${index}`, parameters: { type: "object", properties: { a: { type: "string", pattern: "\\p{L}{0,1000}".repeat(15) } } } });
    expect(issuesOf(testDocument({ clientTools: [heavy(0), heavy(1)] }))).toEqual([refused.replace("clientTools.0", "clientTools.1")]);
    expect(issuesOf(testDocument({ clientTools: [{ ...tool, timeoutSeconds: 0 }] }))).toEqual(["clientTools.0.timeoutSeconds: Too small: expected number to be >=1"]);
    expect(issuesOf(testDocument({ clientTools: [{ ...tool, extra: true }] }))).toEqual(['clientTools.0: Unrecognized key: "extra"']);
  });
});
