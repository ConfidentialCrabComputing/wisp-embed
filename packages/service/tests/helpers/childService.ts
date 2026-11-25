import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { ServiceConfig } from "../../src/config.js";

const servicePackage = fileURLToPath(new URL("../..", import.meta.url));
const entry = fileURLToPath(new URL("./childServiceMain.ts", import.meta.url));

export interface ChildService {
  url: string;
  kill: () => Promise<void>;
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => child.once("exit", () => resolve()));
}

/*
 * Runs the service in a child process on a fixed port, so a test can kill it
 * with SIGKILL, leaving whatever it was doing undone, and start another one
 * on the same port, database and root key.
 */
export async function startChildService(config: ServiceConfig): Promise<ChildService> {
  const child = fork(entry, [JSON.stringify({ ...config, rootKey: Buffer.from(config.rootKey).toString("hex") })], { cwd: servicePackage, execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const url = await new Promise<string>((resolve, reject) => {
    child.once("message", (message: { url: string }) => resolve(message.url));
    child.once("exit", (code) => reject(new Error(`The child service exited with ${code}`)));
  });
  return {
    url,
    kill: async () => {
      child.kill("SIGKILL");
      await exited(child);
    },
  };
}
