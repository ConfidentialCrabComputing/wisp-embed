import { describe, expect, it } from "vitest";
import { documentSchemaFor } from "../src/assistantDocument.js";
import { loadCatalogue } from "../src/catalogue.js";
import { testDocument } from "./helpers/api.js";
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

describe("the Assistant document", () => {
  it("accepts a complete document and fills the image limits with their defaults", () => {
    expect(schema.parse(testDocument())).toEqual({
      ...testDocument(),
      limits: { tokensPerEndUserPerDay: 100_000, concurrentTurnsPerEndUser: 2, imageBytes: 2 * 1024 * 1024, imagesPerMessage: 5 },
    });
  });

  it("refuses unknown fields, missing fields and a model other than the configured one", () => {
    expect(issuesOf(testDocument({ clientTools: [] }))).toEqual([': Unrecognized key: "clientTools"']);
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
});
