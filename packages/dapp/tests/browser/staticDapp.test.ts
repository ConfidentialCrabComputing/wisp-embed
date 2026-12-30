import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestAssistant, createTestOrganization, newClerkOrganizationID, publicDocument } from "../../../service/tests/helpers/api.js";
import { requestBodies } from "../../../service/tests/helpers/tools.js";
import { buildProblems, readBuild } from "../../scripts/buildCheck.js";
import { portfolioTool } from "../../src/portfolio.js";
import { buildDapp, conversationOf, injectWallet, serveStatic, spendAssistantDay, startDappService } from "./dappStack.js";
import type { DappService, InnerCall, StaticHost } from "./dappStack.js";

const ada = "0xada0000000000000000000000000000000000001";
const bao = "0xba00000000000000000000000000000000000002";
const browserWallet = { address: "0xBEEF000000000000000000000000000000000007", chainID: "0x1", balance: "0x1bc16d674ec80000" };
const signingMethods = /sign|sendTransaction|sendRawTransaction|^wallet_/i;

let dist: string;
let host: StaticHost;
let stack: DappService;
let organizationID: string;
let assistantID: string;
let budgetAssistantID: string;
let browser: Browser;
const contexts: BrowserContext[] = [];
const pageRequests: string[] = [];

beforeAll(async () => {
  dist = await buildDapp();
  host = await serveStatic(dist);
  stack = await startDappService();
  const organization = await createTestOrganization(stack.service.url, "Example", newClerkOrganizationID());
  organizationID = organization.organizationID;
  const document = publicDocument({ allowedOrigins: [host.origin], clientTools: [portfolioTool] });
  ({ assistantID } = await createTestAssistant(stack.service.url, organization.apiKey.key, document));
  ({ assistantID: budgetAssistantID } = await createTestAssistant(stack.service.url, organization.apiKey.key, document));
  browser = await chromium.launch();
});

afterEach(async () => {
  await Promise.all(contexts.splice(0).map((context) => context.close()));
});

afterAll(async () => {
  await browser?.close();
  await stack?.close();
  await host?.close();
  if (dist) {
    await rm(dist, { recursive: true, force: true });
  }
  if (!host || !stack) {
    return;
  }
  const allowed = new Set([host.origin, stack.service.url]);
  expect(pageRequests.filter((url) => url.startsWith("http") && !allowed.has(new URL(url).origin))).toEqual([]);
  expect(host.requests.filter((path) => path.startsWith("/api/"))).toEqual([]);
});

async function context(): Promise<BrowserContext> {
  const created = await browser.newContext();
  contexts.push(created);
  await injectWallet(created, browserWallet);
  return created;
}

async function opened(from: BrowserContext, options: { assistant?: string; portfolio?: string } = {}): Promise<Page> {
  host.setConfig({ serviceURL: stack.service.url, assistantID: options.assistant ?? assistantID, portfolio: options.portfolio ?? "fixtures", verification: "off" });
  const page = await from.newPage();
  page.on("request", (request) => pageRequests.push(request.url()));
  await page.goto(`${host.origin}/`);
  await page.getByText("Portfolio assistant").waitFor();
  return page;
}

async function ask(page: Page, text: string): Promise<string> {
  const answers = page.locator('li[data-role="assistant"]');
  const before = await answers.count();
  await page.getByLabel("Your question").fill(text);
  await page.getByRole("button", { name: "Send" }).click();
  await answers.nth(before).filter({ hasText: "Read:" }).waitFor();
  return (await answers.nth(before).textContent()) ?? "";
}

async function toolResultTurn(address: string): Promise<string | undefined> {
  for (const call of stack.inner) {
    if (call.method === "POST" && conversationOf(call.path) && (await call.body).includes("toolResults") && (await call.body).includes(address)) {
      return conversationOf(call.path);
    }
  }
  return undefined;
}

async function walletCalls(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { walletCalls: string[] }).walletCalls);
}

function history(page: Page) {
  return page.locator('ul[aria-label="history"] > li');
}

function opens(calls: InnerCall[], conversationID: string): boolean {
  return calls.some((call) => call.method === "GET" && call.path.includes(`/conversations/${conversationID}`));
}

describe("the static build", () => {
  it("carries no API key, no Session Token route and no config", async () => {
    expect(buildProblems(await readBuild(dist))).toEqual([]);
  });
});

describe("the static dapp with the demo wallets", () => {
  it("sends each wallet's portfolio to its own Conversation, keeps each history apart over a reload and deletes a Conversation", async () => {
    const page = await opened(await context());
    await page.getByRole("button", { name: /^Ada/ }).click();
    await page.getByText("No Conversation yet for this wallet.").waitFor();
    expect(await ask(page, "What does this wallet hold?")).toContain(ada);
    await expect.poll(() => page.locator('li[data-role="tools"] pre').first().textContent()).toContain('"USDC"');
    const fromAda = await toolResultTurn(ada);
    expect(fromAda).toBeDefined();
    expect(requestBodies(stack.fake).at(-1)?.messages.find((message) => message.role === "tool")?.content).toContain(ada);

    await page.getByRole("button", { name: /^Bao/ }).click();
    await page.getByText("No Conversation yet for this wallet.").waitFor();
    const answer = await ask(page, "And this one?");
    expect(answer).toContain(bao);
    expect(answer).not.toContain(ada);
    const fromBao = await toolResultTurn(bao);
    expect(fromBao).toBeDefined();
    expect(fromBao).not.toBe(fromAda);

    await page.getByRole("button", { name: /^Ada/ }).click();
    await expect.poll(() => history(page).count()).toBe(1);
    await page.reload();
    await expect.poll(() => history(page).count()).toBe(1);
    await history(page).first().getByRole("button").first().click();
    await expect.poll(() => page.locator('li[data-role="tools"] pre').first().textContent()).toContain(ada);
    expect(opens(stack.inner, fromAda ?? "")).toBe(true);

    await history(page).first().getByRole("button", { name: /^Delete/ }).click();
    await page.getByText("No Conversation yet for this wallet.").waitFor();
    await page.reload();
    await page.getByText("No Conversation yet for this wallet.").waitFor();
    await page.getByRole("button", { name: /^Bao/ }).click();
    await expect.poll(() => history(page).count()).toBe(1);

    await page.getByRole("button", { name: "Disconnect" }).click();
    await page.getByText(/Connect a wallet/).waitFor();
    expect(await walletCalls(page)).toEqual([]);
  });

  it("explains a shared budget refusal and calls no model", async () => {
    await spendAssistantDay(organizationID, budgetAssistantID, 50_000_000);
    const page = await opened(await context(), { assistant: budgetAssistantID });
    await page.getByRole("button", { name: /^Ada/ }).click();
    const modelCalls = requestBodies(stack.fake).length;
    await page.getByLabel("Your question").fill("What does this wallet hold?");
    await page.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => page.getByRole("alert").textContent()).toContain("This site's assistant used its shared budget for today. You can ask again at");
    await page.getByLabel("Your question").fill("Again");
    expect(await page.getByRole("button", { name: "Send" }).isDisabled()).toBe(true);
    expect(requestBodies(stack.fake)).toHaveLength(modelCalls);
  });
});

describe("the static dapp with a browser wallet", () => {
  it("reads the native balance with read methods only and asks for no signature or transaction", async () => {
    const page = await opened(await context(), { portfolio: "wallet" });
    await page.getByRole("button", { name: "Browser wallet" }).click();
    await page.getByText("No Conversation yet for this wallet.").waitFor();
    expect(await ask(page, "What is my balance?")).toContain('"amount":"2"');
    expect(await toolResultTurn(browserWallet.address.toLowerCase())).toBeDefined();
    expect(await walletCalls(page)).toEqual(["eth_requestAccounts", "eth_chainId", "eth_chainId", "eth_getBalance", "eth_chainId"]);
    await page.reload();
    await expect.poll(() => history(page).count()).toBe(1);
    const calls = await walletCalls(page);
    expect(calls).toEqual(["eth_accounts", "eth_chainId"]);
    expect(calls.filter((method) => signingMethods.test(method))).toEqual([]);
  });
});

describe("the static dapp without storage", () => {
  it("works for the visit when IndexedDB is blocked, says so, and starts a new history after a reload", async () => {
    const blocked = await context();
    await blocked.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new DOMException("The storage is blocked", "SecurityError");
      };
    });
    const page = await opened(blocked);
    await page.getByRole("button", { name: /^Ada/ }).click();
    expect(await ask(page, "What does this wallet hold?")).toContain(ada);
    await expect.poll(() => page.getByRole("status").textContent()).toContain("after a reload the page starts a new history");
    await expect.poll(() => history(page).count()).toBe(1);
    await page.reload();
    await page.getByText("No Conversation yet for this wallet.").waitFor();
  });

  it("starts without a wallet when sessionStorage throws", async () => {
    const blocked = await context();
    await blocked.addInitScript(() => {
      Object.defineProperty(window, "sessionStorage", {
        get: () => {
          throw new DOMException("The storage is blocked", "SecurityError");
        },
      });
    });
    const page = await opened(blocked);
    await page.getByRole("button", { name: /^Ada/ }).click();
    expect(await ask(page, "What does this wallet hold?")).toContain(ada);
    await page.reload();
    await page.getByText(/Connect a wallet/).waitFor();
  });
});
