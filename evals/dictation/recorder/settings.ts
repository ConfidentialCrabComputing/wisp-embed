import path from "node:path";

export const wavDirectory = path.join(import.meta.dirname, ".work", "wav");
export const sampleRate = 24000;
export const wavHeaderBytes = 44;
