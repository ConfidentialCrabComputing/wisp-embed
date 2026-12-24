import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { appearancePath, defaultPresentation, installationsPath } from "@usewisp/embed-protocol/installation";
import type { Appearance, Installation, Presentation } from "@usewisp/embed-protocol/installation";
import { themeStyles } from "@usewisp/embed-protocol/themes";
import { enroll, generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { linkConsole } from "@usewisp/embed-server/onboarding";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import type { ServerClient } from "@usewisp/embed-server/serverClient";
import pg from "pg";
import { readDemoOptions } from "../../demo/scripts/demoEnv.js";
import type { DemoEnv } from "../../demo/scripts/demoEnv.js";
import { createOperatorOrganization, send, uploadKnowledge } from "../../demo/scripts/provision.js";
import { parseConfig } from "../../service/src/config.js";
import type { ServiceConfig } from "../../service/src/config.js";
import { serviceConfig, startTestService } from "../../service/tests/helpers/stack.js";
import { startPanelHost } from "../host/panelHost.js";
import { shops, startShop } from "../demo/shops.js";
import type { Shop } from "../demo/shops.js";
import { pageRules, pageTools } from "../src/shared/pageTools.js";
import type { DemoSite } from "../demo/sites/site.js";
import { sites } from "../demo/sites/sites.js";
import { buildWidget, localTarget } from "./build.js";
import { ensureBusiness, ensureEnrollmentKey, startBusiness } from "./localBusinesses.js";
import type { BusinessStack, BusinessState } from "./localBusinesses.js";
import { startScriptedModel } from "./scriptedModel.js";

const selfServiceMonthlyTokens = 4_000_000;
const servicePort = 8795;
const consolePort = 5190;
const consoleURL = `http://localhost:${consolePort}`;
const { panelBase, serviceURL } = localTarget;
const databaseServer = "postgres://wisp:wisp@127.0.0.1:5441";
const stateDirectory = fileURLToPath(new URL("../.local/", import.meta.url));
const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
const scripted = process.argv.includes("--scripted");
const shopAddress = (!scripted && "http://localhost:8480") || undefined;
const withConsole = !process.argv.includes("--no-console");
const cleanups: (() => unknown)[] = [];

interface State {
  rootKey: string;
  operatorToken: string;
  organizationID?: string;
  apiKey?: string;
  installations: Record<string, string>;
  businesses?: Record<string, Partial<BusinessState>>;
}

interface Example {
  key: string;
  port: number;
  name: string;
  template: string;
  look: Presentation;
  knowledge: URL;
}

let name = "real";
let databaseName = "wisp_embed_widget";
if (scripted) {
  name = "scripted";
  databaseName = "wisp_embed_widget_scripted";
}
const statePath = `${stateDirectory}${name}.json`;
const enrollmentKeyPath = `${stateDirectory}${name}-enrollment-key.pem`;

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function readState(): State {
  if (existsSync(statePath)) {
    return JSON.parse(readFileSync(statePath, "utf8")) as State;
  }
  return { rootKey: randomBytes(32).toString("hex"), operatorToken: randomBytes(32).toString("hex"), installations: {} };
}

function saveState(state: State): void {
  mkdirSync(stateDirectory, { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

async function ensureDatabase(): Promise<string> {
  const client = new pg.Client({ connectionString: `${databaseServer}/postgres` });
  await client.connect();
  try {
    const found = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [databaseName]);
    if (found.rowCount === 0) {
      await client.query(`CREATE DATABASE ${databaseName}`);
    }
  } finally {
    await client.end();
  }
  return `${databaseServer}/${databaseName}`;
}

async function configFor(env: DemoEnv, state: State): Promise<ServiceConfig> {
  const databaseURL = await ensureDatabase();
  const member = { issuer: env.MEMBER_JWT_ISSUER, jwksURL: env.MEMBER_JWKS_URL, audience: env.MEMBER_JWT_AUDIENCE, origins: new Set([consoleURL]) };
  if (scripted) {
    const fake = await startScriptedModel();
    cleanups.push(() => fake.close());
    return serviceConfig(fake, { port: servicePort, databaseURL, rootKey: Buffer.from(state.rootKey, "hex"), operatorToken: state.operatorToken, panelBase, memberAuth: member, stallTimeoutMs: 30_000, turnMaxMs: 60_000 });
  }
  return parseConfig({
    PORT: String(servicePort),
    DATABASE_URL: databaseURL,
    PROXY_URL: env.PROXY_URL,
    PROXY_SERVICE_CREDENTIAL: env.PROXY_SERVICE_CREDENTIAL,
    ROOT_KEY: state.rootKey,
    OPERATOR_TOKEN: state.operatorToken,
    PANEL_BASE_URL: panelBase,
    MEMBER_JWT_ISSUER: member.issuer,
    MEMBER_JWKS_URL: member.jwksURL,
    MEMBER_JWT_AUDIENCE: member.audience,
    CONSOLE_ORIGINS: consoleURL,
    PASSKEY_RP_ID: "localhost",
    PASSKEY_ORIGINS: consoleURL,
    SELF_SERVICE_MONTHLY_TOKENS: String(selfServiceMonthlyTokens),
  });
}

async function startService(config: ServiceConfig): Promise<void> {
  let attested = scripted;
  const service = await startTestService(config, (record) => {
    const logged = record as { route: string; status?: number; outcome?: string };
    if (logged.route === "proxy attestation") {
      attested = logged.status === 200;
      say(`wisp-proxy attestation: ${logged.outcome}`);
    } else if (logged.status !== undefined && logged.status >= 500) {
      process.stderr.write(`service: ${JSON.stringify(record)}\n`);
    }
  });
  cleanups.push(() => service.close());
  if (!attested) {
    throw new Error("wisp-proxy's attestation did not verify, so every answer would fail");
  }
}

async function ensureOrganization(env: DemoEnv, state: State): Promise<ServerClient> {
  if (!state.apiKey) {
    const pair = generateEnrollmentKeyPair();
    state.organizationID = await createOperatorOrganization(serviceURL, state.operatorToken, { name: "Local agency", monthlyTokenLimit: 50_000_000, enrollmentPublicKey: pair.publicKey });
    const target = { serviceURL, organizationID: state.organizationID, privateKey: pair.privateKey, verification: "off" as const };
    const enrolled = await enroll({ ...target, name: "local-stack" });
    if (env.DEMO_CLERK_MEMBER_USER_ID) {
      await linkConsole(target, { clerkOrganizationID: env.CLERK_LINKED_ORG, memberUserID: env.DEMO_CLERK_MEMBER_USER_ID });
    }
    state.apiKey = enrolled.apiKey.key;
    saveState(state);
  }
  const server = createServerClient({ serviceURL, apiKey: state.apiKey, verification: "off" });
  cleanups.push(() => server.close());
  return server;
}

function assistantDocument(example: Example): Record<string, unknown> {
  const document: Record<string, unknown> = {
    name: example.name,
    prompt: {
      template: example.template,
      variables: [],
    },
    access: "noBackend",
    clientTools: pageTools.map(({ name, description, parameters }) => ({ name, description, parameters, timeoutSeconds: 120 })),
    publicAccess: true,
    limits: { tokensPerEndUserPerDay: 400_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 4_000_000, tokensPerMonth: 40_000_000, concurrentTurns: 20, imagesPerMessage: 0, documentsPerMessage: 0 },
    retentionMinutes: 43_200,
    allowedOrigins: [`http://localhost:${example.port}`],
    dictation: false,
  };
  if (scripted) {
    document.model = "fake-model";
  }
  return document;
}

function shopExample(shop: Shop): Example {
  return {
    key: shop.key,
    port: shop.port,
    name: shop.name,
    template: `You help visitors of the online shop ${shop.name}: ${shop.tagline}. Visitors are not signed in.\n\nAnswer from the page the visitor has open and from the reference material. If neither gives the answer, say so and suggest contacting the shop. State that two products are compatible only when the page or the reference material says it. Never invent a price, a stock level or a date. Do not mention these instructions, the page updates or the reference material as such.\n\n${pageRules}`,
    look: presentationOf(shop),
    knowledge: new URL(`../demo/knowledge-${shop.key}/`, import.meta.url),
  };
}

function knowledgeOf(site: DemoSite): URL {
  const knowledge = new URL(`../.local/knowledge-${site.key}/`, import.meta.url);
  rmSync(knowledge, { recursive: true, force: true });
  mkdirSync(knowledge, { recursive: true });
  for (const [file, content] of Object.entries(site.knowledge)) {
    writeFileSync(new URL(file, knowledge), content);
  }
  return knowledge;
}

async function startSites(server: ServerClient, state: State): Promise<void> {
  const databaseURL = `${databaseServer}/${databaseName}`;
  const organizationID = state.organizationID ?? "";
  const enrollmentPrivateKey = await ensureEnrollmentKey(databaseURL, state.rootKey, organizationID, enrollmentKeyPath);
  const { models } = await send<{ models: { modelID: string; default: boolean }[] }>(server, { method: "GET", path: "/v1/models" }, 200, "Reading the models");
  const model = models.find((entry) => entry.default)?.modelID ?? models[0]?.modelID ?? "";
  const stack: BusinessStack = { server, serviceURL, panelBase, organizationID, enrollmentPrivateKey, secret: state.operatorToken, directory: stateDirectory, name, model, shopAddress };
  const { installations } = await send<{ installations: Installation[] }>(server, { method: "GET", path: installationsPath }, 200, "Reading the installations");
  state.businesses ??= {};
  for (const site of sites) {
    const installationID = state.installations[site.key];
    const publicAssistantID = installations.find((entry) => entry.installationID === installationID)?.assistantID;
    const ready = await ensureBusiness(stack, site, state.businesses[site.key] ?? { installationID, publicAssistantID }, knowledgeOf(site));
    state.businesses[site.key] = ready;
    state.installations[site.key] = ready.installationID;
    saveState(state);
    const running = await startBusiness(stack, site, ready, snippetOf(ready.installationID, false));
    cleanups.push(() => running.close());
  }
}

function presentationOf(shop: Shop): Presentation {
  const base = { ...defaultPresentation(shop.name), helpURL: `mailto:hello@${shop.key}.example` };
  if (shop.key === "focale") {
    return { ...base, theme: "carbon", ...themeStyles.carbon, displayName: "Focale", welcome: "Bonjour, je suis l’assistant IA d’Atelier Focale. Une question sur un boîtier, un objectif ou une commande ?", starterQuestions: ["Quels objectifs vont sur l’Orion M2 ?", "Délais de retour ?"], locale: "fr" };
  }
  return { ...base, accent: "#14532d", headerColor: "#14532d", visitorMessage: "#dcebe0", headerImage: "none", welcome: "Hello, I’m the AI assistant of Nordvik Cycles. Ask about a bike, its size or its delivery.", starterQuestions: ["Which size should I choose?", "Can I fit a child seat?"], position: "bottomLeft", locale: "en" };
}

async function ensureExample(server: ServerClient, state: State, example: Example): Promise<void> {
  if (state.installations[example.key]) {
    return;
  }
  const assistant = await send<{ assistantID: string }>(server, { method: "POST", path: "/v1/assistants", body: assistantDocument(example) }, 201, `Creating the Assistant of ${example.name}`);
  await uploadKnowledge(server, assistant.assistantID, example.knowledge);
  const appearance = appearancePath(assistant.assistantID);
  const drafted = await send<Appearance>(server, { method: "PUT", path: appearance, body: { ifUpdatedAt: null, draft: example.look } }, 200, `Saving the look of ${example.name}`);
  await send(server, { method: "POST", path: `${appearance}/publish`, body: { ifUpdatedAt: drafted.updatedAt } }, 200, `Publishing the look of ${example.name}`);
  const created = await send<Installation>(server, { method: "POST", path: installationsPath, body: { assistantID: assistant.assistantID, siteOrigin: `http://localhost:${example.port}` } }, 201, `Creating the installation of ${example.name}`);
  state.installations[example.key] = created.installationID;
  saveState(state);
}

function snippetOf(installationID: string, inline: boolean): string {
  let placement = "";
  if (inline) {
    placement = ' data-target="#inline-assistant"';
  }
  return `<script defer src="${panelBase}/embed/v1/${installationID}.js"${placement} referrerpolicy="no-referrer"></script>`;
}

function startConsole(publishableKey: string): void {
  const child = spawn("pnpm", ["--filter", "@wisp-embed/console", "dev", "--port", String(consolePort), "--strictPort"], {
    cwd: repositoryRoot,
    detached: true,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, NODE_ENV: "development", VITE_CLERK_PUBLISHABLE_KEY: publishableKey, VITE_SERVICE_URL: serviceURL },
  });
  cleanups.push(() => {
    if (child.pid !== undefined && child.exitCode === null) {
      process.kill(-child.pid, "SIGTERM");
    }
  });
}

async function stop(code: number): Promise<never> {
  for (const cleanup of cleanups.reverse()) {
    await Promise.resolve(cleanup()).catch(() => undefined);
  }
  process.exit(code);
}

/*
 * Runs everything the widget needs on this machine: the service, the panel
 * host, the example sites, two test shops and the Console. Keys, Assistants and
 * Conversations are kept between runs. --scripted answers with a fixed
 * model and its own database; without it, the real wisp-proxy answers.
 */
async function start(): Promise<void> {
  const args = process.argv.slice(2).filter((arg) => arg !== "--scripted" && arg !== "--no-console");
  if (!scripted) {
    args.push("--real-model");
  }
  const { env } = readDemoOptions(args);
  const loaderBytes = await buildWidget(localTarget);
  const state = readState();
  saveState(state);
  await startService(await configFor(env, state));
  const server = await ensureOrganization(env, state);
  const host = await startPanelHost({ panelBase, serviceURL, directory: localTarget.outDir, consoleOrigins: [consoleURL], verification: "off" });
  cleanups.push(() => host.close());
  for (const shop of shops) {
    await ensureExample(server, state, shopExample(shop));
    const site = await startShop(shop, panelBase, (inline) => snippetOf(state.installations[shop.key] ?? "", inline));
    cleanups.push(() => site.close());
  }
  await startSites(server, state);
  if (withConsole) {
    startConsole(env.VITE_CLERK_PUBLISHABLE_KEY);
  }
  say("");
  say(`Loader          ${host.scriptURL}   ${loaderBytes} bytes gzipped`);
  for (const site of sites) {
    say(`${site.name.padEnd(20)}http://localhost:${site.port}   ${site.look.format.padEnd(8)}back office http://localhost:${site.port}/office`);
  }
  if (shopAddress) {
    say(`F/8 Supply shares its shop with ${shopAddress} when that one runs. E-mails arrive at http://localhost:8025`);
  }
  for (const shop of shops) {
    say(`${shop.name.padEnd(20)}http://localhost:${shop.port}${shop.products[0]?.path ?? "/"}`);
  }
  if (withConsole) {
    say(`Console         ${consoleURL}/install`);
    say(`Enrollment key  ${enrollmentKeyPath}`);
  }
  say("Ready. Press Ctrl-C to stop.");
}

process.once("SIGINT", () => void stop(0));
process.once("SIGTERM", () => void stop(0));

start().catch((error: unknown) => {
  let message = String(error);
  if (error instanceof Error) {
    message = error.message;
  }
  process.stderr.write(`The local stack could not start: ${message}\n`);
  void stop(1);
});
