import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultEmbeddingModelDirectory } from "../src/config.js";
import manifest from "../src/embeddingModel.json" with { type: "json" };
import { fileSha256 } from "../src/onnxEmbedder.js";

const destination = process.env.EMBEDDING_MODEL_DIR ?? defaultEmbeddingModelDirectory;

for (const [relative, expected] of Object.entries(manifest.files)) {
  const target = join(destination, relative);
  if (existsSync(target) && (await fileSha256(target)) === expected) {
    continue;
  }
  const url = `https://huggingface.co/${manifest.repo}/resolve/${manifest.revision}/${relative}`;
  console.log(`fetching ${relative} ...`);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(`${target}.tmp`, Buffer.from(await response.arrayBuffer()));
  const actual = await fileSha256(`${target}.tmp`);
  if (actual !== expected) {
    throw new Error(`${relative}: sha256 mismatch (got ${actual})`);
  }
  renameSync(`${target}.tmp`, target);
}
console.log(`embedding model ready at ${destination}`);
