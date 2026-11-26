import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { FileProcessor, ProcessedFile } from "./knowledgeProcessing.js";
import type { WorkerMessage } from "./knowledgeWorker.js";
import { embeddingModelID } from "./onnxEmbedder.js";

/*
 * From source the worker is knowledgeWorker.ts and needs tsx; in the built
 * image this module is dist/main.js and the worker is dist/knowledgeWorker.js.
 */
const fromSource = import.meta.url.endsWith(".ts");

const workerPath = fileURLToPath(new URL(`./knowledgeWorker.${import.meta.url.slice(-2)}`, import.meta.url));

const workerArgv: string[] = [];
if (fromSource) {
  workerArgv.push("--import", "tsx");
}

const servicePackage = fileURLToPath(new URL("..", import.meta.url));

export const defaultStallMs = 60_000;

function startWorker(modelDirectory: string, gone: (child: ChildProcess) => void): ChildProcess {
  const child = fork(workerPath, [modelDirectory], { cwd: servicePackage, execArgv: workerArgv, serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"] });
  child.on("error", () => gone(child));
  child.on("exit", () => gone(child));
  return child;
}

/*
 * Processes files in a child process, one at a time, so that parsing and
 * inference never hold up the service's event loop. A file on which the
 * child reports no progress for stallMs (loading the model, the split, or
 * one batch), or whose child ends or cannot be reached, kills the child and
 * is rejected; a child that ends while idle is forgotten too. The next file
 * starts a new child, which loads the model again. close() kills the child,
 * rejecting the file in progress, and every later file.
 */
export function isolatedProcessor(modelDirectory: string, stallMs = defaultStallMs): FileProcessor {
  let worker: ChildProcess | undefined;
  let closed = false;
  const forget = (child: ChildProcess) => {
    if (worker === child) {
      worker = undefined;
    }
  };
  return {
    model: embeddingModelID,
    process: (file) =>
      new Promise<ProcessedFile>((resolve, reject) => {
        if (closed) {
          reject(new Error("The processor is closed"));
          return;
        }
        const current = worker ?? startWorker(modelDirectory, forget);
        worker = current;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const settle = () => {
          clearTimeout(timer);
          current.off("message", onMessage);
          current.off("exit", fail);
        };
        function fail(): void {
          settle();
          current.kill("SIGKILL");
          forget(current);
          reject(new Error("The child process stalled or ended"));
        }
        const watch = () => {
          clearTimeout(timer);
          timer = setTimeout(fail, stallMs);
        };
        function onMessage(message: WorkerMessage): void {
          if (message.kind === "progress") {
            watch();
            return;
          }
          settle();
          if (message.kind === "done") {
            resolve(message.file);
            return;
          }
          reject(new Error("The file could not be processed"));
        }
        current.on("message", onMessage);
        current.on("exit", fail);
        watch();
        current.send(file, (error) => {
          if (error) {
            fail();
          }
        });
      }),
    close: () => {
      closed = true;
      worker?.kill("SIGKILL");
      worker = undefined;
    },
  };
}
