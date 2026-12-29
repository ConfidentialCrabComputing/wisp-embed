import { describe, expect, it } from "vitest";
import {
  emptyDraft,
  emptyTool,
  promptVariables,
  toDocument,
  toDraft,
} from "../src/assistantForm.js";
import { fieldOf, issueErrors } from "../src/assistantIssues.js";
import { modelLabel, priceLabel, modelOptionLabel, regionLabel } from "../src/modelLabels.js";
import { document, models } from "./fixtures.js";

describe("promptVariables", () => {
  it("derives each slot once, in order, ignoring triple braces and invalid names", () => {
    expect(
      promptVariables(
        "Hi {{plan}} {{userName}} {{plan}} {{{raw}}} {{Bad}} {{ spaced }}",
      ),
    ).toEqual(["plan", "userName"]);
    expect(promptVariables("")).toEqual([]);
  });
});

describe("drafts", () => {
  it("round-trip a whole document", () => {
    expect(toDocument(toDraft(document))).toEqual({ document, errors: {} });
  });

  it("read a document without document limits as the defaults, and leave a default limit out, so a service without them accepts it", () => {
    const { documentBytes, documentsPerMessage, ...older } = document.limits;
    expect([documentBytes, documentsPerMessage]).not.toEqual([10 * 1024 * 1024, 5]);
    const draft = toDraft({ ...document, limits: older });
    expect([draft.documentBytes, draft.documentsPerMessage]).toEqual([String(10 * 1024 * 1024), "5"]);
    expect(toDocument(draft)).toEqual({ document: { ...document, limits: older }, errors: {} });
    expect(toDocument({ ...draft, documentsPerMessage: "0" }).document.limits).toEqual({ ...older, documentsPerMessage: 0 });
  });

  it("leave the Assistant's caps out when empty, keep them through a save, and refuse them out of range", () => {
    expect(toDraft(document)).toMatchObject({ tokensPerDay: "", tokensPerMonth: "", concurrentTurns: "" });
    expect(toDocument(toDraft(document)).document.limits).not.toHaveProperty("tokensPerDay");
    const capped = { ...document, limits: { ...document.limits, tokensPerDay: 50_000, tokensPerMonth: 1_000_000, concurrentTurns: 3 } };
    expect(toDocument(toDraft(capped))).toEqual({ document: capped, errors: {} });
    const { errors } = toDocument({ ...toDraft(document), tokensPerDay: "0", tokensPerMonth: "1000000000001", concurrentTurns: "2.5" });
    expect(errors).toEqual({
      tokensPerDay: "Enter a whole number, 1 to 1000000000000.",
      tokensPerMonth: "Enter a whole number, 1 to 1000000000000.",
      concurrentTurns: "Enter a whole number, 1 to 10000.",
    });
    expect(["limits.tokensPerDay", "limits.tokensPerMonth", "limits.concurrentTurns"].map(fieldOf)).toEqual(["tokensPerDay", "tokensPerMonth", "concurrentTurns"]);
  });

  it("keep realtime dictation through a save, and drop it with dictation off, since the service refuses that pair", () => {
    const realtime = { ...document, dictation: true, realtimeDictation: true };
    expect(toDocument(toDraft(realtime)).document.realtimeDictation).toBe(true);
    expect(toDocument({ ...toDraft(realtime), dictation: false }).document).not.toHaveProperty("realtimeDictation");
  });

  it("start empty with the given model and a usable tool skeleton", () => {
    const draft = {
      ...emptyDraft("fake-model"),
      name: "Support",
      clientTools: [emptyTool()],
    };
    expect(toDocument(draft)).toMatchObject({
      errors: {},
      document: {
        name: "Support",
        model: "fake-model",
        clientTools: [
          {
            name: "",
            parameters: { type: "object", properties: {} },
            timeoutSeconds: 30,
          },
        ],
        retentionMinutes: 60,
      },
    });
  });

  it("refuse every invalid field locally before sending anything", () => {
    const draft = {
      ...emptyDraft(""),
      clientTools: [
        { ...emptyTool(), parameters: "{", timeoutSeconds: "0" },
        {
          ...emptyTool(),
          parameters: '{"type":"string"}',
          timeoutSeconds: "121",
        },
        { ...emptyTool(), parameters: "[]", timeoutSeconds: "1.5" },
      ],
      tokensPerEndUserPerDay: "",
      concurrentTurnsPerEndUser: "101",
      imageBytes: "0",
      imagesPerMessage: "-1",
      retentionMinutes: "14",
    };
    expect(toDocument(draft).errors).toEqual({
      name: "Enter a name.",
      model: "Choose a model.",
      template: "Enter a prompt template.",
      "clientTools.0.name": "Enter a tool name.",
      "clientTools.0.description": "Enter a description.",
      "clientTools.1.name": "Enter a tool name.",
      "clientTools.1.description": "Enter a description.",
      "clientTools.2.name": "Enter a tool name.",
      "clientTools.2.description": "Enter a description.",
      "clientTools.0.parameters": "The parameters are not valid JSON.",
      "clientTools.0.timeoutSeconds": "Enter a whole number, 1 to 120.",
      "clientTools.1.parameters":
        'The parameters are a JSON Schema whose type is "object".',
      "clientTools.1.timeoutSeconds": "Enter a whole number, 1 to 120.",
      "clientTools.2.parameters":
        'The parameters are a JSON Schema whose type is "object".',
      "clientTools.2.timeoutSeconds": "Enter a whole number, 1 to 120.",
      tokensPerEndUserPerDay: "Enter a whole number, 1 or more.",
      concurrentTurnsPerEndUser: "Enter a whole number, 1 to 100.",
      imageBytes: "Enter a whole number, 1 or more.",
      imagesPerMessage: "Enter a whole number, 0 or more.",
      retentionMinutes: "Enter a whole number, 15 or more.",
    });
  });

  it("refuse a name longer than 100 characters", () => {
    const draft = { ...toDraft(document), name: "a".repeat(101) };
    expect(toDocument(draft).errors).toEqual({ name: "Use 100 characters or fewer." });
  });

  it("accept the timeout and retention boundaries", () => {
    const draft = {
      ...toDraft(document),
      retentionMinutes: "15",
      clientTools: [
        { ...emptyTool(), name: "a", description: "d", timeoutSeconds: "1" },
        { ...emptyTool(), name: "b", description: "d", timeoutSeconds: "120" },
      ],
    };
    expect(toDocument(draft).errors).toEqual({});
  });

  it("trim origins, one per line", () => {
    const draft = {
      ...toDraft(document),
      allowedOrigins: " https://a.example \n\nhttps://b.example\n",
    };
    expect(toDocument(draft).document.allowedOrigins).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
  });
});

describe("service issues", () => {
  it("map dotted paths, including indexed Client Tools, to form fields", () => {
    const paths: [string, string][] = [
      ["name", "name"],
      ["prompt.template", "template"],
      ["prompt.variables", "template"],
      ["prompt", "template"],
      ["model", "model"],
      ["limits.tokensPerEndUserPerDay", "tokensPerEndUserPerDay"],
      ["limits.concurrentTurnsPerEndUser", "concurrentTurnsPerEndUser"],
      ["limits.imageBytes", "imageBytes"],
      ["limits.imagesPerMessage", "imagesPerMessage"],
      ["retentionMinutes", "retentionMinutes"],
      ["dictation", "dictation"],
      ["realtimeDictation", "realtimeDictation"],
      ["allowedOrigins.1", "allowedOrigins"],
      ["allowedOrigins", "allowedOrigins"],
      ["clientTools.3.parameters", "clientTools.3.parameters"],
      ["clientTools.0.name", "clientTools.0.name"],
      ["clientTools.2.timeoutSeconds", "clientTools.2.timeoutSeconds"],
      ["clientTools.1.description", "clientTools.1.description"],
      ["clientTools", "clientTools"],
      ["", "form"],
      ["somethingElse", "form"],
    ];
    for (const [path, field] of paths) {
      expect(fieldOf(path)).toBe(field);
    }
  });

  it("keep the first message for each field", () => {
    expect(
      issueErrors([
        { path: "name", message: "first" },
        { path: "name", message: "second" },
        { path: "", message: "general" },
      ]),
    ).toEqual({ name: "first", form: "general" });
  });
});

describe("model labels", () => {
  it("describe price and distinct regions, and fall back to the id", () => {
    const [model] = models;
    if (!model) {
      throw new Error("fixture");
    }
    expect(priceLabel(model)).toBe("$1 in / $2 out per million tokens");
    expect(regionLabel(model)).toBe("eu-west, us-east");
    expect(modelOptionLabel(model)).toBe("Fake Model — $1 in / $2 out per million tokens — eu-west, us-east");
    const unpublished = { ...model, regions: [{ providerID: "a", region: null }] };
    expect([regionLabel(unpublished), modelOptionLabel(unpublished)]).toEqual(["", "Fake Model — $1 in / $2 out per million tokens"]);
    expect(modelLabel(models, "fake-model")).toBe("Fake Model");
    expect(modelLabel(models, "withdrawn-model")).toBe("withdrawn-model");
  });
});
