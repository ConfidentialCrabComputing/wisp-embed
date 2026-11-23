import { describe, expect, it } from "vitest";
import type { Admission } from "../src/browserAccess.js";
import type { KnowledgeRetriever } from "../src/knowledgeRetrieval.js";
import { retrievedPassages } from "../src/turnRoute.js";

const admission = { claims: { organizationID: "o" }, assistant: { assistantID: "a", knowledgeRevision: 1 } } as unknown as Admission;

describe("the passages of a Turn", () => {
  it("are given up at the Turn's deadline when the embedder never answers, and are unavailable when retrieval fails", async () => {
    const hanging: KnowledgeRetriever = { retrieve: () => new Promise(() => undefined) };
    const started = performance.now();
    expect(await retrievedPassages(hanging, admission, [], performance.now() + 50)).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1_000);
    const failing: KnowledgeRetriever = { retrieve: () => Promise.reject(new Error("inference failed")) };
    expect(await retrievedPassages(failing, admission, [], performance.now() + 5_000)).toBeUndefined();
  });
});
