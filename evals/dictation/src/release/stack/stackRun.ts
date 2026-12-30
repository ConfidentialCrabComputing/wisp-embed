import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { parseConfig } from "../../../../../packages/service/src/config.js";
import type { ServiceConfig } from "../../../../../packages/service/src/config.js";
import type { ServiceLogRecord } from "../../../../../packages/service/src/log.js";
import type { RunningService } from "../../../../../packages/service/src/service.js";
import { createTestAssistant, createTestOrganization, operatorToken, testDocument } from "../../../../../packages/service/tests/helpers/api.js";
import type { FakeProxy } from "../../../../../packages/service/tests/helpers/fakeProxy.js";
import { mintSessionToken } from "../../../../../packages/service/tests/helpers/sealed.js";
import { clerkOrganizationConstraint, isUniqueConflict } from "../../../../../packages/service/src/organizations.js";
import { createOrganizationLinker, databaseURL, serviceConfig, startTestService } from "../../../../../packages/service/tests/helpers/stack.js";
import type { OrganizationLinker } from "../../../../../packages/service/tests/helpers/stack.js";
import type { PageOutcome, PageRun } from "./page.js";

export interface StackProxy {
  url: string;
  credential: string;
  attestation: "on" | "off";
  clerkOrganizationID: string;
}

export interface OpenedStack {
  serviceURL: string;
  origin: string;
  assistantID: string;
  logs: ServiceLogRecord[];
  mints: () => number;
  launch: (wavFile: string) => Promise<Browser>;
  run: (browser: Browser, run: Omit<PageRun, "serviceURL" | "assistantID">, timeoutMs: number) => Promise<PageOutcome>;
  close: () => Promise<void>;
}

const pageSource = fileURLToPath(new URL("./page.ts", import.meta.url));

async function pageBundle(): Promise<string> {
  const result = await build({ entryPoints: [pageSource], bundle: true, format: "esm", platform: "browser", target: "chrome120", write: false, logLevel: "silent" });
  return result.outputFiles[0]?.text ?? "";
}

function attestationOf(proxy: StackProxy): ServiceConfig["proxyAttestation"] {
  if (proxy.attestation === "off") {
    return "off";
  }
  return parseConfig({ DATABASE_URL: databaseURL, PROXY_URL: proxy.url, PROXY_SERVICE_CREDENTIAL: proxy.credential, ROOT_KEY_SOURCE: "env", ROOT_KEY: randomBytes(32).toString("hex"), OPERATOR_TOKEN: operatorToken }).proxyAttestation;
}

async function servePage(script: string): Promise<{ server: Server; origin: string }> {
  const html = '<!doctype html><meta charset="utf-8"><title>wisp realtime measure</title><script type="module" src="/page.js"></script>';
  const server = createServer((request, response) => {
    if (request.url === "/page.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(script);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function linkMeasureOrganization(linker: OrganizationLinker, organizationID: string, clerkOrganizationID: string): Promise<void> {
  try {
    await linker.link(organizationID, clerkOrganizationID);
  } catch (error) {
    if (isUniqueConflict(error, clerkOrganizationConstraint)) {
      const holder = await linker.holder(clerkOrganizationID);
      throw new Error(`CLERK_ORGANIZATION_ID ${clerkOrganizationID} is already linked to Organization ${holder ?? "unknown"} in this database: another measure, an interrupted one or the Console. Name another Clerk organization, or unlink that Organization once nothing uses it`, { cause: error });
    }
    throw error;
  }
}

/*
 * Starts the stack's own Embed service against the given wisp-proxy, with a
 * new Organization linked, until the stack closes, to the Clerk organization
 * wisp-proxy bills for the run, and an Assistant that has dictation and
 * realtime on and allows the measuring page's origin, and serves that page,
 * which bundles the real SDK from source. Each run opens a new browser context, so it
 * starts on a new encrypted channel, and mints Session Tokens on demand for
 * the End User it names. Chromium reads the microphone from a WAV file,
 * looped.
 */
export async function openStack(proxy: StackProxy): Promise<OpenedStack> {
  const logs: ServiceLogRecord[] = [];
  const config = serviceConfig({ url: proxy.url } as FakeProxy, { proxyURL: proxy.url, proxyServiceCredential: proxy.credential, proxyAttestation: attestationOf(proxy), stallTimeoutMs: 30_000 });
  const service: RunningService = await startTestService(config, (record) => logs.push(record));
  let page: { server: Server; origin: string } | undefined;
  let key: string;
  let assistant: { assistantID: string };
  const linker = createOrganizationLinker(databaseURL, 1);
  let organizationID = "";
  const unlink = async () => {
    try {
      if (organizationID) {
        await linker.unlink(organizationID);
      }
    } catch (error) {
      console.error(`Organization ${organizationID} could not be unlinked from CLERK_ORGANIZATION_ID ${proxy.clerkOrganizationID}: ${String(error)}. Unlink it before the next measure that names this Clerk organization.`);
    } finally {
      await linker.close().catch(() => undefined);
    }
  };
  try {
    page = await servePage(await pageBundle());
    const organization = await createTestOrganization(service.url, "Realtime measures");
    organizationID = organization.organizationID;
    await linkMeasureOrganization(linker, organizationID, proxy.clerkOrganizationID);
    key = organization.apiKey.key;
    assistant = await createTestAssistant(service.url, key, testDocument({ dictation: true, realtimeDictation: true, allowedOrigins: [page.origin] }));
  } catch (error) {
    const opened = page;
    if (opened) {
      await new Promise<void>((resolve) => opened.server.close(() => resolve()));
    }
    await unlink();
    await service.close().catch(() => undefined);
    throw error;
  }
  const served = page;
  const browsers: Browser[] = [];
  let mints = 0;
  return {
    serviceURL: service.url,
    origin: served.origin,
    assistantID: assistant.assistantID,
    logs,
    mints: () => mints,
    launch: async (wavFile) => {
      const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wavFile}`, "--autoplay-policy=no-user-gesture-required"] });
      browsers.push(browser);
      return browser;
    },
    run: async (browser, run, timeoutMs) => {
      const context = await browser.newContext({ permissions: ["microphone"] });
      try {
        const tab = await context.newPage();
        await tab.exposeFunction("mintToken", (endUserID: string) => {
          mints += 1;
          return mintSessionToken({ serviceURL: service.url, apiKey: key, assistantID: assistant.assistantID, endUserID, promptVariables: { plan: "pro" } });
        });
        await tab.goto(served.origin);
        await tab.waitForFunction(() => typeof window.runDictation === "function");
        const running = tab.evaluate(async (argument) => window.runDictation(argument), { ...run, serviceURL: service.url, assistantID: assistant.assistantID });
        running.catch(() => undefined);
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`The dictation did not end within ${timeoutMs} ms`)), timeoutMs);
        });
        try {
          return await Promise.race([running, late]);
        } finally {
          clearTimeout(timer);
        }
      } finally {
        await context.close();
      }
    },
    close: async () => {
      await Promise.allSettled(browsers.map((browser) => browser.close()));
      await new Promise<void>((resolve) => served.server.close(() => resolve()));
      await unlink();
      await service.close();
    },
  };
}
