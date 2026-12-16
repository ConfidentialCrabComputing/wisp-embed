import { readdirSync } from "node:fs";

export interface ChildMemory {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
  arrayBuffers: number;
  openFiles: number;
}

const collect = globalThis.gc;

if (!collect) {
  throw new Error("Run the measured service with --expose-gc");
}

function measure(): ChildMemory {
  collect?.();
  collect?.();
  const usage = process.memoryUsage();
  return { rss: usage.rss, heapTotal: usage.heapTotal, heapUsed: usage.heapUsed, external: usage.external, arrayBuffers: usage.arrayBuffers, openFiles: readdirSync("/dev/fd").length };
}

process.on("message", (message: unknown) => {
  if (message === "measure") {
    process.send?.({ memory: measure() });
  }
});
