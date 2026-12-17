import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadCatalogue, parseCatalogue, publicModel } from "../src/catalogue.js";
import { fixtureCatalogue, fixtureCataloguePath } from "./helpers/stack.js";

const fixture = fixtureCatalogue();
const [first = {}, second = {}] = fixture.models;

function withModels(models: unknown[]): unknown {
  return { ...fixture, models };
}

describe("the model catalogue", () => {
  it("finds models by id and names the single default", () => {
    const catalogue = loadCatalogue(fixtureCataloguePath);
    expect(catalogue.defaultModel.modelID).toBe("fake-model");
    expect(catalogue.defaultModel.contextTokens).toBe(131072);
    expect(catalogue.defaultModel.outputTokens).toBe(4096);
    expect(catalogue.find("fake-other")?.label).toBe("Fake Other");
    expect(catalogue.find("fake-a:fixed:fake-model")).toBeUndefined();
  });

  it("gives each model its own outputTokens, else the catalogue's, and lists it publicly", () => {
    const catalogue = parseCatalogue(withModels([first, { ...second, outputTokens: 16_384 }]));
    expect([catalogue.find("fake-model")?.outputTokens, catalogue.find("fake-other")?.outputTokens]).toEqual([4096, 16_384]);
    expect(publicModel(catalogue.models[1] ?? catalogue.defaultModel).outputTokens).toBe(16_384);
  });

  it("publishes one price per model, the highest of its providers, and every provider's region", () => {
    expect(loadCatalogue(fixtureCataloguePath).models.map(publicModel)).toEqual([
      {
        modelID: "fake-model",
        label: "Fake Model",
        default: true,
        images: true,
        outputTokens: 4096,
        price: { usdPerMillionInputTokens: 0.2, usdPerMillionCachedInputTokens: 0.2, usdPerMillionOutputTokens: 2 },
        regions: [
          { providerID: "fake-a", region: "eu-west" },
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
        regions: [{ providerID: "fake-a", region: "eu-west" }],
      },
    ]);
  });

  it("refuses an empty, duplicated or ambiguous catalogue at startup", () => {
    const invalid: [unknown, string][] = [
      [withModels([]), "models: Too small"],
      [withModels([first, first]), "models: A model id is listed twice"],
      [withModels([{ ...first, default: false }, second]), "models: Exactly one model must be the default"],
      [withModels([first, { ...second, default: true }]), "models: Exactly one model must be the default"],
      [withModels([{ ...first, modelID: "redpill:fixed:x" }]), "models.0.modelID: A model id is letters, digits, dots, dashes and underscores"],
      [withModels([{ ...first, modelID: " spaced " }]), "models.0.modelID: A model id is letters, digits, dots, dashes and underscores"],
      [withModels([{ ...first, providers: [] }]), "models.0.providers: Too small"],
      [withModels([{ ...second, default: true, providers: [...(second.providers as unknown[]), ...(second.providers as unknown[])] }]), "models.0.providers: A provider is listed twice"],
      [withModels([{ ...first, tiers: ["best"] }]), 'models.0: Unrecognized key: "tiers"'],
      [{ models: fixture.models, outputTokens: 4096 }, "verdict: Invalid input"],
      [{ ...fixture, outputTokens: 0 }, "outputTokens: Too small"],
      [withModels([{ ...first, contextTokens: 1000 }]), "models.0.contextTokens: Too small"],
      [withModels([{ ...first, contextTokens: undefined }]), "models.0.contextTokens: Invalid input"],
      [{ ...fixture, outputTokens: 65_536, models: [{ ...first, contextTokens: 65_536 }] }, "models.0.contextTokens: The context of fake-model must be larger than its outputTokens"],
      [withModels([first, { ...second, contextTokens: 32_768, outputTokens: 32_768 }]), "models.1.contextTokens: The context of fake-other must be larger than its outputTokens"],
      [withModels([{ ...first, outputTokens: 255 }]), "models.0.outputTokens: Too small"],
      [withModels([{ ...first, outputTokens: 65_537 }]), "models.0.outputTokens: Too big"],
      [withModels([{ ...first, outputTokens: 1000.5 }]), "models.0.outputTokens: Invalid input"],
      ["not an object", "catalogue: Invalid input"],
    ];
    for (const [value, message] of invalid) {
      expect(() => parseCatalogue(value), message).toThrow(`The model catalogue is invalid: ${message}`);
    }
    const firstProvider = (first.providers as Record<string, unknown>[])[0];
    for (const [provider, path] of [
      [{ ...firstProvider, regionSource: "http://example.com/source" }, "regionSource"],
      [{ ...firstProvider, regionRetrievedAt: "yesterday" }, "regionRetrievedAt"],
    ] as const) {
      expect(() => parseCatalogue(withModels([{ ...first, providers: [provider] }]))).toThrow(`models.0.providers.0.${path}`);
    }
    const negative = { ...first, providers: [{ ...firstProvider, rates: { inputPerMillion: -1, cachedInputPerMillion: null, outputPerMillion: 1 } }] };
    expect(() => parseCatalogue(withModels([negative]))).toThrow("models.0.providers.0.rates.inputPerMillion");
  });

  it("refuses a missing file or one that is not JSON", () => {
    const directory = mkdtempSync(join(tmpdir(), "catalogue-"));
    writeFileSync(join(directory, "broken.json"), "{");
    expect(() => loadCatalogue(join(directory, "missing.json"))).toThrow("The model catalogue could not be read as JSON");
    expect(() => loadCatalogue(join(directory, "broken.json"))).toThrow("The model catalogue could not be read as JSON");
  });
});
