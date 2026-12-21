import { randomUUID } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type { BrowserContext } from "playwright";
import { build } from "vite";
import type { RunningService } from "../../../service/src/service.js";
import { startFakeProxy } from "../../../service/tests/helpers/fakeProxy.js";
import type { FakeProxy } from "../../../service/tests/helpers/fakeProxy.js";
import { databaseURL, serviceConfig, startTestService } from "../../../service/tests/helpers/stack.js";
import { textReply, toolCallReply, toolContents } from "../../../service/tests/helpers/tools.js";

export interface StaticHost {
  origin: string;
  requests: string[];
  setConfig: (config: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

export interface InnerCall {
  method: string;
  path: string;
  body: Promise<string>;
}

export interface DappService {
  fake: FakeProxy;
  service: RunningService;
  inner: InnerCall[];
  close: () => Promise<void>;
}

export interface WalletScript {
  address: string;
  chainID: string;
  balance: string;
}

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const contentTypes: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

export async function buildDapp(): Promise<string> {
  const outDir = await mkdtemp(join(tmpdir(), "wisp-dapp-"));
  await build({ root: packageRoot, logLevel: "silent", build: { outDir, emptyOutDir: true } });
  return outDir;
}

/*
 * Serves the built files as any static host would, plus the config.json
 * that the host writes. It records every path the page asks for.
 */
export async function serveStatic(directory: string): Promise<StaticHost> {
  const requests: string[] = [];
  let config = "{}";
  const server: Server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://host").pathname;
    requests.push(path);
    if (path === "/config.json") {
      response.writeHead(200, { "content-type": "application/json" }).end(config);
      return;
    }
    let file = normalize(path);
    if (file === "/") {
      file = "/index.html";
    }
    readFile(join(directory, file))
      .then((body) => response.writeHead(200, { "content-type": contentTypes[extname(file)] ?? "application/octet-stream" }).end(body))
      .catch(() => response.writeHead(404).end());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    setConfig: (next) => {
      config = JSON.stringify(next);
    },
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/*
 * Starts the real service with a fake model that asks for getPortfolio on
 * each message, then answers with what the tool sent. It records the
 * decrypted path and body of every request the page sends in the channel.
 */
export async function startDappService(): Promise<DappService> {
  const fake = await startFakeProxy();
  let calls = 0;
  fake.set({
    responder: (request) => {
      if (request.messages.at(-1)?.role === "tool") {
        return textReply(`Read: ${toolContents(request).join(" | ")}`);
      }
      calls += 1;
      return toolCallReply([{ callID: `call-${calls}`, name: "getPortfolio", parts: ["{}"] }]);
    },
  });
  const inner: InnerCall[] = [];
  const service = await startTestService(serviceConfig(fake), () => undefined, (request) => {
    inner.push({ method: request.method, path: new URL(request.url).pathname, body: request.clone().text().catch(() => "") });
  });
  return {
    fake,
    service,
    inner,
    close: async () => {
      await service.close();
      await fake.close();
    },
  };
}

export async function spendAssistantDay(organizationID: string, assistantID: string, tokens: number): Promise<void> {
  const database = new pg.Pool({ connectionString: databaseURL, max: 1 });
  try {
    await database.query(
      `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, created_at)
       VALUES ($1, 'turn', 0, $2, $3, $4, 'fake-model', $5, 0, 0, false, now())`,
      [randomUUID(), organizationID, assistantID, Buffer.alloc(32, 7), tokens],
    );
  } finally {
    await database.end();
  }
}

/*
 * Injects an EIP-1193 wallet that records every method the page calls. It
 * answers the read methods and refuses any other method, as a wallet does
 * for a method it does not support.
 */
export async function injectWallet(context: BrowserContext, wallet: WalletScript): Promise<void> {
  await context.addInitScript((answers: WalletScript) => {
    const calls: string[] = [];
    const reads: Record<string, unknown> = { eth_requestAccounts: [answers.address], eth_accounts: [answers.address], eth_chainId: answers.chainID, eth_getBalance: answers.balance };
    Object.assign(window, {
      walletCalls: calls,
      ethereum: {
        request: async ({ method }: { method: string }) => {
          calls.push(method);
          if (method in reads) {
            return reads[method];
          }
          throw Object.assign(new Error(`${method} is not supported`), { code: 4200 });
        },
        on: () => undefined,
        removeListener: () => undefined,
      },
    });
  }, wallet);
}

export function conversationOf(path: string): string | undefined {
  return /\/conversations\/([^/]+)\/turns$/.exec(path)?.[1];
}
