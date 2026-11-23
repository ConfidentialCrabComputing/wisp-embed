import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { defaultEmbeddingModelDirectory } from "../src/config.js";
import { embeddingDimensions } from "../src/embedder.js";
import { isolatedProcessor } from "../src/knowledgeChild.js";

function workers(): number[] {
  try {
    return execFileSync("pgrep", ["-P", String(process.pid), "-f", "knowledgeWorker"], { encoding: "utf8" }).trim().split("\n").map(Number);
  } catch {
    return [];
  }
}

async function noWorkerLeft(): Promise<void> {
  await expect.poll(workers, { timeout: 10_000, interval: 50 }).toEqual([]);
}

const small = { mediaType: "text/markdown" as const, content: "# Refunds\n\nCustomers can get a refund within thirty days.", allowance: 10 };

describe("the Knowledge Base child process", () => {
  it("reduces, splits and embeds a file outside the service's process", { timeout: 60_000 }, async () => {
    const processor = isolatedProcessor(defaultEmbeddingModelDirectory);
    try {
      const processed = await processor.process(small);
      expect(processed.passages).toEqual([{ headingPath: ["Refunds"], text: "Customers can get a refund within thirty days." }]);
      expect(processed.vectors.map((vector) => [vector instanceof Float32Array, vector.length])).toEqual([[true, embeddingDimensions]]);
    } finally {
      processor.close();
    }
  });

  it("kills a child that makes no progress in time, without holding up the event loop, and starts a new one for the next file", { timeout: 120_000 }, async () => {
    const processor = isolatedProcessor(defaultEmbeddingModelDirectory, 15_000);
    let longestGap = 0;
    let last = performance.now();
    const ticker = setInterval(() => {
      longestGap = Math.max(longestGap, performance.now() - last);
      last = performance.now();
    }, 20);
    try {
      await processor.process(small);
      const quadratic = { mediaType: "text/markdown" as const, content: "1. ".repeat(24_000), allowance: 50_000 };
      await expect(processor.process(quadratic)).rejects.toThrow("stalled");
      expect(longestGap).toBeLessThan(1_000);
      expect((await processor.process(small)).passages).toHaveLength(1);
    } finally {
      clearInterval(ticker);
      processor.close();
    }
  });

  it("survives a child that ended while idle, rejecting at most the file sent to it, and starts a new one", { timeout: 60_000 }, async () => {
    const processor = isolatedProcessor(defaultEmbeddingModelDirectory);
    try {
      await processor.process(small);
      for (const pid of workers()) {
        process.kill(pid, "SIGKILL");
      }
      await noWorkerLeft();
      await processor.process(small).catch(() => undefined);
      expect((await processor.process(small)).passages).toHaveLength(1);
    } finally {
      processor.close();
    }
  });

  it("rejects every file once closed, without starting a child", async () => {
    const processor = isolatedProcessor(defaultEmbeddingModelDirectory);
    processor.close();
    await expect(processor.process(small)).rejects.toThrow("closed");
    expect(workers()).toEqual([]);
  });

  it("rejects a file whose child cannot load the model", { timeout: 60_000 }, async () => {
    const processor = isolatedProcessor("/nonexistent/multilingual-e5-small");
    try {
      await expect(processor.process(small)).rejects.toThrow();
    } finally {
      processor.close();
    }
  });
});
