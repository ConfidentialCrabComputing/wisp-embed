import { fork } from "node:child_process";
import type { ChildProcess, ForkOptions } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
  DocumentMediaType,
  DocumentRefusal,
} from "@usewisp/embed-protocol/documentKind";
import { z } from "zod";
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
const firstReaderID = 100_000;
const maxReaderTasks = 64;
const cleanupRounds = 50;
const cleanupPauseMs = 20;
let nextReaderID = firstReaderID;
const runningReaderIDs = new Set<number>();

const refusalSchema: z.ZodType<DocumentRefusal> = z.enum([
  "unsupportedDocument",
  "legacyOffice",
  "protectedOffice",
]);

const answerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("read"),
    document: z.object({
      segments: z.array(
        z.object({ label: z.string().optional(), text: z.string() }),
      ),
      cut: z.boolean(),
    }),
    pageCount: z.int().nonnegative().optional(),
  }),
  z.object({ kind: z.literal("unreadable") }),
  z.object({ kind: z.literal("refused"), reason: refusalSchema }),
]);

/*
 * The child's answer, checked as untrusted input: an answer of another shape
 * is unreadable, and the media type is the one the service found, never one
 * the child names.
 */
function answerOf(message: unknown, mediaType: DocumentMediaType): ReadDocument {
  const answer = answerSchema.safeParse(message);
  if (!answer.success || answer.data.kind === "unreadable") {
    return { kind: "unreadable", mediaType };
  }
  if (answer.data.kind === "refused") {
    return answer.data;
  }
  return {
    kind: "read",
    mediaType,
    document: answer.data.document,
    pageCount: answer.data.pageCount,
  };
}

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

function asRoot(): boolean {
  return process.getuid?.() === 0;
}

function processEntries(): string[] {
  try {
    return readdirSync("/proc").filter((entry) => /^\d+$/.test(entry));
  } catch {
    return [];
  }
}

function endedReaderID(uid: number): boolean {
  return uid >= firstReaderID && uid < nextReaderID && !runningReaderIDs.has(uid);
}

function leftoverProcesses(): number[] {
  const found: number[] = [];
  for (const entry of processEntries()) {
    try {
      const status = readFileSync(`/proc/${entry}/status`, "utf8");
      const uid = Number(/^Uid:\s+(\d+)/m.exec(status)?.[1]);
      const zombie = /^State:\s+Z/m.test(status);
      if (endedReaderID(uid) && !zombie) {
        found.push(Number(entry));
      }
    } catch {
      continue;
    }
  }
  return found;
}

/*
 * Kills the processes left under the user IDs of readers that ended. A
 * reader never starts a process, so any process left comes from a reader
 * that a hostile file took over. The service kills them as root, which they
 * cannot signal back, round after round until a round finds none alive, and
 * again each time a reader ends. A scan of /proc is not atomic, so a process
 * that forks fast enough can escape a round: this frees resources, and the
 * isolation between readers comes from user IDs that are never used twice.
 */
async function killLeftovers(): Promise<void> {
  for (let round = 0; round < cleanupRounds; round += 1) {
    const left = leftoverProcesses();
    if (left.length === 0) {
      return;
    }
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        continue;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, cleanupPauseMs));
  }
}

/*
 * How a child starts. Under root it runs under a user ID that no reader had
 * before, through prlimit, so that it holds at most 64 processes and threads
 * at once: a reader that a hostile file takes over cannot fill the machine
 * with processes, nor reach the reader of another document.
 */
function childLaunch(readerID: number | undefined): Pick<ForkOptions, "execPath" | "execArgv" | "uid" | "gid"> {
  if (readerID === undefined) {
    return { execArgv: workerArguments() };
  }
  return {
    execPath: "/usr/bin/prlimit",
    execArgv: [`--nproc=${maxReaderTasks}`, "--", process.execPath, ...workerArguments()],
    uid: readerID,
    gid: readerID,
  };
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
 * gets no environment and, when the service runs as root, runs under a user
 * ID of its own, so a hostile file that takes over a reader can neither read
 * the service's environment in /proc nor reach dstack's socket under /run;
 * the processes it could start are bounded and killed once its reader ends.
 */
export function isolatedDocumentReader(
  deadlineMs = documentDeadlineMs,
  residentLimit = maxResidentBytes,
): DocumentReader {
  return (name, bytes, mediaType) =>
    new Promise<ReadDocument>((resolve) => {
      let readerID: number | undefined;
      if (asRoot()) {
        readerID = nextReaderID;
        nextReaderID += 1;
        runningReaderIDs.add(readerID);
      }
      let released = false;
      const release = () => {
        if (readerID !== undefined && !released) {
          released = true;
          runningReaderIDs.delete(readerID);
          void killLeftovers();
        }
      };
      let child: ChildProcess;
      try {
        child = fork(workerPath, [], {
          cwd: servicePackage,
          env: {},
          serialization: "advanced",
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          ...childLaunch(readerID),
        });
      } catch {
        release();
        resolve({ kind: "unreadable", mediaType });
        return;
      }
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
        release();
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
      child.on("message", (message: unknown) => settle(answerOf(message, mediaType)));
      child.on("error", () => {
        release();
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
