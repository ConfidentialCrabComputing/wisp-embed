import { readDocument } from "./documentRead.js";
import type { ReadDocument } from "./documentRead.js";

export interface DocumentJob {
  name: string;
  bytes: Uint8Array;
}

const send = (message: ReadDocument) => process.send?.(message);

process.on("message", (job: DocumentJob) => {
  void readDocument(job.name, job.bytes).then(send, () => send({ kind: "refused", reason: "unsupportedDocument" }));
});

process.on("disconnect", () => process.exit(0));
