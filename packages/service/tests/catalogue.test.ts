import { describe, expect, it } from "vitest";
import { catalogueModelsFrom, createCatalogue, modelDisplayName, publicModel } from "../src/catalogue.js";
import { fixtureCatalogue, fixtureCataloguePolicy, fixtureProxyModels, proxyModelsWith } from "./helpers/catalogueFixture.js";

const policy = fixtureCataloguePolicy;

function modelIDs(value: unknown): string[] {
  return catalogueModelsFrom(value, policy).map((model) => model.modelID);
}

describe("the model catalogue", () => {
  it("finds models by id and names the policy's default", () => {
    const catalogue = fixtureCatalogue();
    expect(catalogue.defaultModel?.modelID).toBe("fake-model");
    expect(catalogue.defaultModel?.contextTokens).toBe(131072);
    expect(catalogue.defaultModel?.outputTokens).toBe(4096);
    expect(catalogue.find("fake-other")?.label).toBe("Fake Other");
    expect(catalogue.find("fake-other")?.images).toBe(false);
    expect(catalogue.find("fake-a:fixed:fake-model")).toBeUndefined();
  });

  it("takes the first model as default when the proxy does not list the policy's", () => {
    const models = catalogueModelsFrom(fixtureProxyModels(), { ...policy, defaultModelID: "gone" });
    expect(models.map((model) => [model.modelID, model.default])).toEqual([
      ["fake-model", true],
      ["fake-other", false],
    ]);
  });

  it("names each model from its ID, as the Wisp desktop does", () => {
    const names = ["kimi-k2-6", "kimi-k3-1-pro", "qwen3-8-27b", "qwen4-35b-a3b", "qwen4-uncensored", "glm-5-3-flash", "deepseek-v4-1-flash"].map(modelDisplayName);
    expect(names).toEqual(["Kimi K2.6", "Kimi K3.1 PRO", "QWEN3.8 27B", "QWEN4 35B A3B", "QWEN4 Uncensored", "GLM 5.3 Flash", "Deepseek V4.1 Flash"]);
  });

  it("gives each model the policy's outputTokens for it, else the policy's default, and lists it publicly", () => {
    const models = catalogueModelsFrom(fixtureProxyModels(), { ...policy, outputTokensByModel: { "fake-other": 16_384 } });
    expect(models.map((model) => model.outputTokens)).toEqual([4096, 16_384]);
    expect(models.map((model) => publicModel(model).outputTokens)).toEqual([4096, 16_384]);
  });

  it("publishes one price per model, the highest of its providers, and every provider with no published region", () => {
    expect(fixtureCatalogue().models.map(publicModel)).toEqual([
      {
        modelID: "fake-model",
        label: "Fake Model",
        default: true,
        images: true,
        outputTokens: 4096,
        price: { usdPerMillionInputTokens: 0.2, usdPerMillionCachedInputTokens: 0.2, usdPerMillionOutputTokens: 2 },
        regions: [
          { providerID: "fake-a", region: null },
          { providerID: "fake-b", region: null },
        ],
      },
      {
        modelID: "fake-other",
        label: "Fake Other",
        default: false,
        images: false,
        outputTokens: 4096,
        price: { usdPerMillionInputTokens: 0.5, usdPerMillionCachedInputTokens: 0.25, usdPerMillionOutputTokens: 3 },
        regions: [{ providerID: "fake-a", region: null }],
      },
    ]);
  });

  it("leaves out models without a known context larger than their output budget, without a priced provider, or listed twice", () => {
    const fakeOther = (change: Record<string, unknown>) => proxyModelsWith((model) => {
      if (model.id === "fake-other") {
        return { ...model, ...change };
      }
      return model;
    });
    expect(modelIDs(fakeOther({ context_length: undefined }))).toEqual(["fake-model"]);
    expect(modelIDs(fakeOther({ context_length: 4096 }))).toEqual(["fake-model"]);
    expect(modelIDs(fakeOther({ providers: [{ id: "fake-a", inputCostPerMillion: 1 }] }))).toEqual(["fake-model"]);
    expect(modelIDs(fakeOther({ providers: undefined }))).toEqual(["fake-model"]);
    expect(modelIDs(fakeOther({ id: "redpill:fixed:x" }))).toEqual(["fake-model"]);
    expect(modelIDs(fakeOther({ id: "fake-model" }))).toEqual(["fake-model"]);
    const partly = catalogueModelsFrom(fakeOther({ providers: [{ id: "fake-a" }, { id: "fake-b", inputCostPerMillion: 1, outputCostPerMillion: 2 }] }), policy);
    expect(partly[1]?.providers).toEqual([{ providerID: "fake-b", rates: { inputPerMillion: 1, cachedInputPerMillion: null, outputPerMillion: 2 } }]);
  });

  it("refuses a body that is not a model list or keeps no model", () => {
    expect(() => catalogueModelsFrom("not an object", policy)).toThrow("The proxy model list is invalid");
    expect(() => catalogueModelsFrom({ object: "list" }, policy)).toThrow("The proxy model list is invalid");
    expect(() => catalogueModelsFrom({ object: "list", data: [] }, policy)).toThrow("The proxy lists no usable model");
    expect(() => catalogueModelsFrom(proxyModelsWith((model) => ({ ...model, providers: [] })), policy)).toThrow("The proxy lists no usable model");
  });

  it("starts empty with the policy's default model ID, stands in for an unlisted model, and tells whether a replacement changes the listed model IDs", () => {
    const catalogue = createCatalogue(policy);
    expect([catalogue.models, catalogue.defaultModel, catalogue.defaultModelID, catalogue.find("fake-model")]).toEqual([[], undefined, "fake-model", undefined]);
    expect(catalogue.unlisted("qwen4-35b-a3b")).toMatchObject({ modelID: "qwen4-35b-a3b", label: "QWEN4 35B A3B", images: false, outputTokens: 4096, providers: [] });
    expect(createCatalogue({ ...policy, outputTokensByModel: { "kimi-k3-1-pro": 16_384 } }).unlisted("kimi-k3-1-pro").outputTokens).toBe(16_384);
    expect([catalogue.unlisted("constructor").outputTokens, catalogue.unlisted("toString").outputTokens]).toEqual([4096, 4096]);
    const models = catalogueModelsFrom(fixtureProxyModels(), policy);
    expect(catalogue.replace(models)).toBe(true);
    expect(catalogue.find("fake-model")?.label).toBe("Fake Model");
    expect(catalogue.replace(models.map((model) => ({ ...model, label: "Renamed" })))).toBe(false);
    expect(catalogue.find("fake-model")?.label).toBe("Renamed");
    expect(catalogue.replace(models.slice(0, 1))).toBe(true);
    expect(catalogue.find("fake-other")).toBeUndefined();
  });
});
