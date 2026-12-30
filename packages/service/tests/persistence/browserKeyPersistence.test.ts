import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { RunningService } from "../../src/service.js";
import { createTestAssistant, createTestOrganization, newClerkOrganizationID, publicDocument } from "../helpers/api.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import type { FakeProxy } from "../helpers/fakeProxy.js";
import { serviceConfig, startTestService } from "../helpers/stack.js";
import type { PageApi } from "./pageApi.js";
import { bundlePage, servePage } from "./pageServer.js";
import type { PageServer } from "./pageServer.js";

let fake: FakeProxy;
let service: RunningService;
let site: PageServer;
let otherSite: PageServer;
let assistantID: string;
let browser: Browser;
const profiles: string[] = [];
const contexts: BrowserContext[] = [];

beforeAll(async () => {
  const script = await bundlePage();
  [site, otherSite] = await Promise.all([servePage(script), servePage(script)]);
  fake = await startFakeProxy();
  fake.set({ deltas: ["Hello from the site"] });
  service = await startTestService(serviceConfig(fake));
  const organization = await createTestOrganization(service.url, "Example", newClerkOrganizationID());
  ({ assistantID } = await createTestAssistant(service.url, organization.apiKey.key, publicDocument({ allowedOrigins: [site.origin, otherSite.origin] })));
  browser = await chromium.launch();
});

afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
  await Promise.all(profiles.splice(0).map((profile) => rm(profile, { recursive: true, force: true })));
});

afterAll(async () => {
  await browser.close();
  await service.close();
  await fake.close();
  await site.close();
  await otherSite.close();
});

async function profile(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "wisp-embed-profile-"));
  profiles.push(directory);
  return directory;
}

async function persistent(directory: string): Promise<BrowserContext> {
  const context = await chromium.launchPersistentContext(directory);
  contexts.push(context);
  return context;
}

async function fresh(): Promise<BrowserContext> {
  const context = await browser.newContext();
  contexts.push(context);
  return context;
}

async function opened(context: BrowserContext, at = site): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${at.origin}/?service=${encodeURIComponent(service.url)}&assistant=${assistantID}`);
  await page.waitForFunction(() => "wisp" in window);
  return page;
}

async function run<K extends keyof PageApi>(page: Page, method: K, argument = ""): Promise<Awaited<ReturnType<PageApi[K]>>> {
  const answer = await page.evaluate(([name, value]) => (window as unknown as { wisp: Record<string, (value: string) => Promise<unknown>> }).wisp[name]?.(value), [method, argument] as const);
  return answer as Awaited<ReturnType<PageApi[K]>>;
}

async function reloaded(page: Page): Promise<Page> {
  await page.reload();
  await page.waitForFunction(() => "wisp" in window);
  return page;
}

describe("a static site's Browser Key in Chromium", () => {
  it("keeps the history across a reload and a restart of the browser, and deletes it", async () => {
    const directory = await profile();
    const first = await persistent(directory);
    const page = await opened(first);
    const conversationID = await run(page, "send", "Hi");
    await reloaded(page);
    expect(await run(page, "list")).toEqual([conversationID]);
    expect(await run(page, "kinds", conversationID)).toEqual(["endUserMessage", "assistantMessage"]);
    expect(await run(page, "reply", `${conversationID} Again`)).toBe("completed");
    await first.close();

    const restarted = await persistent(directory);
    const back = await opened(restarted);
    expect(await run(back, "list")).toEqual([conversationID]);
    expect(await run(back, "kinds", conversationID)).toHaveLength(4);
    expect(await run(back, "storageReports")).toBe(0);
    await run(back, "remove", conversationID);
    expect(await run(await reloaded(back), "list")).toEqual([]);
  });

  it("keeps one history per wallet scope, A then B then A in one page, across a reload and a restart, and stores no scope in the clear", async () => {
    const directory = await profile();
    const first = await persistent(directory);
    const page = await opened(first);
    const fromA = await run(page, "sendAs", "0xaaaa Hi from A");
    expect(await run(page, "listAs", "0xbbbb")).toEqual([]);
    const fromB = await run(page, "sendAs", "0xbbbb Hi from B");
    expect([await run(page, "listAs", "0xaaaa"), await run(page, "list")]).toEqual([[fromA], []]);
    await reloaded(page);
    expect([await run(page, "listAs", "0xaaaa"), await run(page, "listAs", "0xbbbb")]).toEqual([[fromA], [fromB]]);
    await first.close();

    const back = await opened(await persistent(directory));
    expect([await run(back, "listAs", "0xbbbb"), await run(back, "listAs", "0xaaaa")]).toEqual([[fromB], [fromA]]);
    const slots = await run(back, "slots");
    expect(slots).toHaveLength(3);
    expect(slots.join()).not.toMatch(/0xaaaa|0xbbbb/);
    expect(await run(back, "storageReports")).toBe(0);
  });

  it("gives two first tabs opened at once the same key, so each finds the other's Conversation", async () => {
    const context = await persistent(await profile());
    const [one, two] = await Promise.all([opened(context), opened(context)]);
    const started = await Promise.all([run(one, "send", "From the first tab"), run(two, "send", "From the second tab")]);
    expect(await run(one, "list")).toEqual([...started].sort());
    expect(await run(await reloaded(two), "list")).toEqual([...started].sort());
  });

  it("starts another history on another origin, in another browser profile and after the site's storage is cleared", async () => {
    const context = await persistent(await profile());
    const page = await opened(context);
    const conversationID = await run(page, "send", "Hi");
    expect(await run(await opened(context, otherSite), "list")).toEqual([]);
    expect(await run(await opened(await fresh()), "list")).toEqual([]);
    expect(await run(await opened(context), "list")).toEqual([conversationID]);
    await run(page, "clearStorage");
    expect(await run(await reloaded(page), "list")).toEqual([]);
  });

  it("stores a private key that the page cannot export", async () => {
    const page = await opened(await fresh());
    await run(page, "send", "Hi");
    expect(await run(page, "storedKey")).toEqual({ extractable: false, exported: "refused" });
  });

  it("works for the visit when storage is unavailable, with one key for the page that each client reports once, and starts afresh on reload", async () => {
    const context = await fresh();
    await context.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new DOMException("The storage is blocked", "SecurityError");
      };
    });
    const page = await opened(context);
    const conversationID = await run(page, "send", "Hi");
    expect(await run(page, "list")).toEqual([conversationID]);
    expect(await run(page, "storageReports")).toBe(1);
    expect(await run(page, "listFromSecondClient")).toEqual([conversationID]);
    expect(await run(page, "storageReports")).toBe(2);
    expect(await run(await reloaded(page), "list")).toEqual([]);
    expect(await run(page, "storageReports")).toBe(1);
  });

  it("keeps each wallet scope's key for the visit when storage is unavailable, and starts afresh on reload", async () => {
    const context = await fresh();
    await context.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new DOMException("The storage is blocked", "SecurityError");
      };
    });
    const page = await opened(context);
    const fromA = await run(page, "sendAs", "0xaaaa Hi from A");
    expect(await run(page, "listAs", "0xbbbb")).toEqual([]);
    expect(await run(page, "listAs", "0xaaaa")).toEqual([fromA]);
    expect(await run(await reloaded(page), "listAs", "0xaaaa")).toEqual([]);
  });
});
