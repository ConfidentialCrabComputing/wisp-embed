import { embeddingProcessor } from "./knowledgeProcessing.js";
import type { FileToProcess, ProcessedFile } from "./knowledgeProcessing.js";
import { OnnxEmbedder } from "./onnxEmbedder.js";

export type WorkerMessage = { kind: "progress" } | { kind: "done"; file: ProcessedFile } | { kind: "failed" };

const send = (message: WorkerMessage) => process.send?.(message);

const processor = embeddingProcessor(new OnnxEmbedder(process.argv[2] ?? ""), () => send({ kind: "progress" }));

process.on("message", (file: FileToProcess) => {
  processor.process(file).then(
    (processed) => send({ kind: "done", file: processed }),
    () => send({ kind: "failed" }),
  );
});

process.on("disconnect", () => process.exit(0));
