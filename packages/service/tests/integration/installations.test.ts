import { browserKeyHeader, browserSessionTokenPath, generateBrowserKey, signProof } from "@usewisp/embed-protocol/browserKey";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import { conversationPath, conversationsPath } from "@usewisp/embed-protocol/conversation";
import { appearancePath, defaultPresentation, installationPath, installationsPath, publicInstallationPath } from "@usewisp/embed-protocol/installation";
import type { Appearance, Installation, PublicInstallation } from "@usewisp/embed-protocol/installation";
import { afterEach, beforeEach, expect, it } from "vitest";
import { call, createTestAssistant, createTestOrganization, publicDocument } from "../helpers/api.js";
import type { TestAssistant } from "../helpers/api.js";
import { exchange, openChannel } from "../helpers/fakeEnclave.js";
import type { TestChannel } from "../helpers/fakeEnclave.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const panelBase = "http://localhost:4400";
const firstSite = "https://first.example";
const secondSite = "https://second.example";
const draft = { ...defaultPresentation("Optics"), welcome: "Hello" };

let stack: Stack;
let assistant: TestAssistant;
let appearance: Appearance;
let counter = 0;

beforeEach(async () => {
  stack = await startStack({ panelBase });
  assistant = await createTestAssistant(stack.service.url, stack.key, publicDocument({ allowedOrigins: [firstSite, secondSite] }));
  appearance = (await publish((await save(null)).body.updatedAt)).body;
});

afterEach(() => stack.close());

const api = <T = Installation>(method: string, path: string, body?: unknown, key = stack.key) => call<T>(stack.service.url, method, path, { key, body });

const save = (ifUpdatedAt: string | null, changes: object = {}, key = stack.key) => api<Appearance>("PUT", appearancePath(assistant.assistantID), { ifUpdatedAt, draft: { ...draft, ...changes } }, key);
const publish = (ifUpdatedAt: string | null) => api<Appearance>("POST", `${appearancePath(assistant.assistantID)}/publish`, { ifUpdatedAt });

async function install(siteOrigin: string): Promise<Installation> {
  const created = await api("POST", installationsPath, { assistantID: assistant.assistantID, siteOrigin });
  expect(created.status).toBe(201);
  return created.body;
}

async function sealed(channel: TestChannel, method: string, path: string, headers: Record<string, string>, origin?: string, body?: string) {
  counter += 1;
  let bytes: Uint8Array | undefined;
  if (body !== undefined) {
    bytes = new TextEncoder().encode(body);
  }
  const reply = await exchange(channel, counter, { method, path, headers }, bytes, { origin });
  return { status: reply.head.status, body: JSON.parse(reply.text || "{}") as Record<string, unknown> };
}

async function visitor() {
  const channel = await openChannel(stack.service.url);
  const pair = await generateBrowserKey();
  const proof = (purpose: "sessionToken" | "request") => signProof(pair, purpose, fromB64u(channel.channelID) ?? new Uint8Array(0), assistant.assistantID);
  return {
    mint: async (origin: string) => sealed(channel, "POST", browserSessionTokenPath(assistant.assistantID), { "content-type": "application/json", [browserKeyHeader]: await proof("sessionToken") }, origin, "{}"),
    request: async (token: unknown, origin: string | undefined, path = conversationsPath(assistant.assistantID), method = "GET") => sealed(channel, method, path, { authorization: `Bearer ${String(token)}`, [browserKeyHeader]: await proof("request") }, origin),
  };
}

it("binds a token to the installation it was minted through", async () => {
  const [first, second] = [await install(firstSite), await install(secondSite)];
  expect(first.panelOrigin).not.toBe(second.panelOrigin);
  const browser = await visitor();
  const minted = await browser.mint(first.panelOrigin);
  expect(minted.status).toBe(201);
  expect((await browser.request(minted.body.token, first.panelOrigin)).status).toBe(200);
  for (const elsewhere of [second.panelOrigin, firstSite, undefined]) {
    expect(await browser.request(minted.body.token, elsewhere)).toMatchObject({ status: 403, body: { error: "installationUnavailable" } });
  }
  const direct = await browser.mint(firstSite);
  expect(direct.status).toBe(201);
  expect((await browser.request(direct.body.token, firstSite)).status).toBe(200);
  expect((await browser.request(direct.body.token, first.panelOrigin)).status).toBe(403);
});

it("refuses the tokens of a disabled installation at once and leaves the other sites alone", async () => {
  const [first, second] = [await install(firstSite), await install(secondSite)];
  const browser = await visitor();
  const token = (await browser.mint(first.panelOrigin)).body.token;
  const other = (await browser.mint(second.panelOrigin)).body.token;
  expect((await api("PUT", `${installationPath(first.installationID)}/active`, { active: false })).body.active).toBe(false);
  expect((await browser.request(token, first.panelOrigin)).status).toBe(403);
  const unknown = conversationPath(assistant.assistantID, crypto.randomUUID());
  expect((await browser.request(token, first.panelOrigin, unknown, "DELETE")).status).toBe(403);
  expect((await browser.mint(first.panelOrigin)).status).toBe(403);
  expect((await call(stack.service.url, "GET", publicInstallationPath(first.installationID))).status).toBe(404);
  expect((await browser.request(other, second.panelOrigin)).status).toBe(200);
  await api("PUT", `${installationPath(first.installationID)}/active`, { active: true });
  expect((await browser.request(token, first.panelOrigin)).status).toBe(200);
});

it("stops an installation whose site left the allowed origins", async () => {
  const first = await install(firstSite);
  const browser = await visitor();
  const token = (await browser.mint(first.panelOrigin)).body.token;
  const { access: _access, ...document } = publicDocument({ allowedOrigins: [secondSite] });
  expect((await api("PUT", `/v1/assistants/${assistant.assistantID}`, document)).status).toBe(200);
  expect((await browser.request(token, first.panelOrigin)).status).toBe(403);
  expect((await call(stack.service.url, "GET", publicInstallationPath(first.installationID))).status).toBe(404);
});

it("shows the public only the published version and refuses stale edits", async () => {
  const first = await install(firstSite);
  const edited = await save(appearance.updatedAt, { displayName: "New name", theme: "carbon", headerImage: "data:image/png;base64,iVBORw0KGgo=" });
  expect(edited.status).toBe(200);
  const shown = await call<PublicInstallation>(stack.service.url, "GET", publicInstallationPath(first.installationID));
  expect(shown.body).toEqual({ installationID: first.installationID, assistantID: assistant.assistantID, siteOrigin: firstSite, panelOrigin: first.panelOrigin, version: 1, presentation: draft, madeBy: null });
  expect(await publish(appearance.updatedAt)).toMatchObject({ status: 409, body: { error: "appearanceChanged" } });
  expect(await save(null)).toMatchObject({ status: 409, body: { error: "appearanceChanged" } });
  expect((await publish(edited.body.updatedAt)).body.published).toMatchObject({ version: 2, presentation: { displayName: "New name" } });
});

it("starts from a default look, and refuses scripts disguised as images", async () => {
  const other = await createTestAssistant(stack.service.url, stack.key, publicDocument({ name: "Second shop" }));
  expect((await api<Appearance>("GET", appearancePath(other.assistantID))).body).toMatchObject({ draft: { displayName: "Second shop", theme: "light" }, published: null, updatedAt: null });
  for (const avatarImage of ["https://evil.example/a.png", "data:image/svg+xml;base64,PHN2Zz4=", "data:text/html;base64,PGI+"]) {
    expect((await save(appearance.updatedAt, { avatarImage })).status).toBe(400);
  }
  expect((await api("GET", appearancePath(stack.assistant.assistantID))).status).toBe(409);
});

it("keeps installations inside their Organization, on allowed sites and off the panel host's origins", async () => {
  const first = await install(firstSite);
  const other = await createTestOrganization(stack.service.url, "Other");
  expect((await api("PUT", `${installationPath(first.installationID)}/active`, { active: false }, other.apiKey.key)).status).toBe(404);
  expect((await save(appearance.updatedAt, {}, other.apiKey.key)).status).toBe(404);
  expect((await api<{ installations: Installation[] }>("GET", installationsPath, undefined, other.apiKey.key)).body.installations).toEqual([]);
  expect((await api("POST", installationsPath, { assistantID: assistant.assistantID, siteOrigin: firstSite }, other.apiKey.key)).status).toBe(404);
  expect(await api("POST", installationsPath, { assistantID: assistant.assistantID, siteOrigin: "https://third.example" })).toMatchObject({ status: 409, body: { error: "siteNotAllowed" } });
  expect(await api("POST", installationsPath, { assistantID: stack.assistant.assistantID, siteOrigin: firstSite })).toMatchObject({ status: 409, body: { error: "installationNeedsNoBackend" } });
  expect((await api("POST", "/v1/assistants", publicDocument({ allowedOrigins: [first.panelOrigin] }))).status).toBe(400);
});

it("shows nothing of an installation while public access is off", async () => {
  const first = await install(firstSite);
  const shown = () => call(stack.service.url, "GET", publicInstallationPath(first.installationID));
  expect((await shown()).status).toBe(200);
  expect((await api("PUT", `/v1/assistants/${assistant.assistantID}/public-access`, { publicAccess: false })).status).toBe(200);
  expect((await shown()).status).toBe(404);
});
