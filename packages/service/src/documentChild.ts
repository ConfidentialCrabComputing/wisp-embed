import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { DocumentMediaType } from "@usewisp/embed-protocol/documentKind";
import type { ReadDocument } from "./documentRead.js";

export type DocumentReader = (
  name: string,
  bytes: Uint8Array,
  mediaType: DocumentMediaType,
) => Promise<ReadDocument>;

export const documentDeadlineMs = 30_000;
const heapMegabytes = 512;

const fromSource = import.meta.url.endsWith(".ts");
const workerPath = fileURLToPath(
  new URL(`./documentWorker.${import.meta.url.slice(-2)}`, import.meta.url),
);
const servicePackage = fileURLToPath(new URL("..", import.meta.url));

function workerArguments(): string[] {
  const execArgv = [`--max-old-space-size=${heapMegabytes}`];
  if (fromSource) {
    execArgv.push("--import", "tsx");
  }
  return execArgv;
}

/*
 * Reads one document in its own child process, with a 512 MB heap and a
 * deadline, so a hostile file can neither hold up the service's event loop
 * nor exhaust its memory. A child that passes the deadline, runs out of
 * memory or ends without an answer is killed, and the document is
 * unreadable. The answer comes once the child has exited, so a reading slot
 * is never freed while its child still holds memory. Each document gets a
 * new child, so nothing of one file is left in memory for the next.
 */
export function isolatedDocumentReader(
  deadlineMs = documentDeadlineMs,
): DocumentReader {
  return (name, bytes, mediaType) =>
    new Promise<ReadDocument>((resolve) => {
      const child = fork(workerPath, [], {
        cwd: servicePackage,
        execArgv: workerArguments(),
        serialization: "advanced",
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      let settled = false;
      let exited = false;
      let answer: ReadDocument | undefined;
      const finish = () => {
        if (answer && exited) {
          resolve(answer);
        }
      };
      const settle = (read: ReadDocument) => {
        if (settled) {
          return;
        }
        settled = true;
        answer = read;
        clearTimeout(timer);
        child.kill("SIGKILL");
        finish();
      };
      child.on("exit", () => {
        exited = true;
        settle({ kind: "unreadable", mediaType });
        finish();
      });
      const unreadable = () => settle({ kind: "unreadable", mediaType });
      const timer = setTimeout(unreadable, deadlineMs);
      child.on("message", (read: ReadDocument) => settle(read));
      child.on("error", () => {
        exited = true;
        unreadable();
        finish();
      });
      child.send({ name, bytes }, (error) => {
        if (error) {
          unreadable();
        }
      });
    });
}
