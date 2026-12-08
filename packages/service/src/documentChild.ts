import { fork } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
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
export const maxResidentBytes = 768 * 1024 * 1024;
const memoryCheckMs = 200;
const unprivilegedID = 65534;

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

function childIdentity(): { uid?: number; gid?: number } {
  if (process.getuid?.() !== 0) {
    return {};
  }
  return { uid: unprivilegedID, gid: unprivilegedID };
}

function markFirstToKill(pid: number): void {
  try {
    writeFileSync(`/proc/${pid}/oom_score_adj`, "1000");
  } catch {
    return;
  }
}

function residentBytes(pid: number): number {
  try {
    const kilobytes = /^VmRSS:\s+(\d+) kB$/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
    return Number(kilobytes ?? 0) * 1024;
  } catch {
    return 0;
  }
}

/*
 * Reads one document in its own child process, with a 512 MB heap, a cap on
 * its resident memory and a deadline, so a hostile file can neither hold up
 * the service's event loop nor exhaust its memory. pdf.js keeps decoded
 * streams outside the heap, so on Linux the child's resident memory is read
 * every 200 ms, and the kernel is told to kill the child before the service
 * when memory runs out. A child that passes the deadline or the memory cap,
 * runs out of heap or ends without an answer is killed, and the document is
 * unreadable. The answer comes once the child has exited, so a reading slot
 * is never freed while its child still holds memory. Each document gets a
 * new child, so nothing of one file is left in memory for the next. The child
 * gets no environment and, when the service runs as root, runs as nobody, so
 * a hostile file that takes over a reader can neither read the service's
 * environment in /proc nor reach dstack's socket under /run.
 */
export function isolatedDocumentReader(
  deadlineMs = documentDeadlineMs,
  residentLimit = maxResidentBytes,
): DocumentReader {
  return (name, bytes, mediaType) =>
    new Promise<ReadDocument>((resolve) => {
      const child = fork(workerPath, [], {
        cwd: servicePackage,
        env: {},
        execArgv: workerArguments(),
        serialization: "advanced",
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        ...childIdentity(),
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
        clearInterval(memory);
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
      const pid = child.pid;
      if (pid !== undefined) {
        markFirstToKill(pid);
      }
      const memory = setInterval(() => {
        if (pid !== undefined && residentBytes(pid) > residentLimit) {
          unreadable();
        }
      }, memoryCheckMs);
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
