import { createHash, createPrivateKey, randomBytes, sign } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { backOfficeKeyMessage, backOfficeKeysPath } from "@usewisp/embed-protocol/backOfficeKey";
import type { BackOfficeKey } from "@usewisp/embed-protocol/backOfficeKey";
import { enrollmentRequestIDBytes } from "@usewisp/embed-protocol/enrollment";
import { appearancePath, defaultPresentation, installationsPath } from "@usewisp/embed-protocol/installation";
import type { Appearance, Installation } from "@usewisp/embed-protocol/installation";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import type { ServerClient } from "@usewisp/embed-server/serverClient";
import pg from "pg";
import { isAnswer, linkShop } from "../../connector/demo/f8Shop.js";
import type { LinkMemory, PendingChange } from "../../connector/demo/f8Shop.js";
import { createEngine } from "../../connector/node/engine.js";
import type { Collections } from "../../connector/node/business.js";
import type { EngineState } from "../../connector/node/engine.js";
import { createPostman } from "../../connector/node/outbox.js";
import type { StaffSigning } from "../../connector/node/routes.js";
import type { ShopLink } from "../../connector/node/shopLink.js";
import { buildOffice } from "../../connector/scripts/build.js";
import { publicAssistantOf, staffAssistantOf } from "../../connector/src/pack.js";
import type { PackAssistant } from "../../connector/src/pack.js";
import { send, uploadKnowledge } from "../../demo/scripts/provision.js";
import { enrollmentBindingPurpose } from "../../service/src/enrollment.js";
import { deriveKey } from "../../service/src/rootKey.js";
import { enrollmentBinding } from "../../service/src/signedRequests.js";
import { serveSite } from "../demo/sites/serveSite.js";
import type { DemoSite } from "../demo/sites/site.js";

export interface BusinessState {
  installationID: string;
  publicAssistantID: string;
  staffAssistantID: string;
  keyID: string;
  privateKey: string;
  revision: string;
}

export interface BusinessStack {
  server: ServerClient;
  serviceURL: string;
  panelBase: string;
  organizationID: string;
  enrollmentPrivateKey: string;
  secret: string;
  directory: string;
  name: string;
  model: string;
  /** The local WooCommerce shop that F/8 Supply shares its products and orders with. */
  shopAddress?: string;
}

interface StoredAssistant {
  assistantID: string;
  updatedAt: string;
}

const mailboxAddress = "http://localhost:8025";
const limits = { tokensPerEndUserPerDay: 2_000_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 8_000_000, tokensPerMonth: 80_000_000, concurrentTurns: 20, imagesPerMessage: 0, documentsPerMessage: 0 };

/*
 * Gives the local Organization an enrollment key that this machine keeps, so
 * that the stack and a Member in the local Console can approve keys. Only
 * the local stack holds the root key this needs.
 */
export async function ensureEnrollmentKey(databaseURL: string, rootKey: string, organizationID: string, path: string): Promise<string> {
  if (existsSync(path)) {
    return readFileSync(path, "utf8");
  }
  const pair = generateEnrollmentKeyPair();
  const publicKey = Buffer.from(pair.publicKey, "base64url");
  const bindingKey = deriveKey(Buffer.from(rootKey, "hex"), enrollmentBindingPurpose);
  const client = new pg.Client({ connectionString: databaseURL });
  await client.connect();
  try {
    await client.query("UPDATE organizations SET enrollment_public_key = $2, enrollment_binding = $3 WHERE organization_id = $1", [organizationID, publicKey, enrollmentBinding(bindingKey, organizationID, publicKey)]);
  } finally {
    await client.end();
  }
  writeFileSync(path, pair.privateKey, { mode: 0o600 });
  return pair.privateKey;
}

async function registerKey(stack: BusinessStack, assistantID: string, name: string): Promise<Pick<BusinessState, "keyID" | "privateKey">> {
  const pair = generateEnrollmentKeyPair();
  const requestID = randomBytes(enrollmentRequestIDBytes);
  const timestamp = Math.floor(Date.now() / 1000);
  const key = { assistantID, name, publicKey: pair.publicKey };
  const signature = sign(null, backOfficeKeyMessage(stack.organizationID, Uint8Array.from(requestID), timestamp, key), createPrivateKey(stack.enrollmentPrivateKey));
  const body = { organizationID: stack.organizationID, requestID: requestID.toString("base64url"), timestamp, signature: signature.toString("base64url"), ...key };
  const registered = await send<BackOfficeKey>(stack.server, { method: "POST", path: backOfficeKeysPath, body }, 201, `Registering the Back-Office Key of ${name}`);
  return { keyID: registered.keyID, privateKey: pair.privateKey };
}

function publicDocument(stack: BusinessStack, site: DemoSite, assistant: PackAssistant): Record<string, unknown> {
  return { ...assistant, prompt: { ...assistant.prompt, template: `${assistant.prompt.template}\n- ${site.rules}` }, model: stack.model, limits, retentionMinutes: 43_200, allowedOrigins: [`http://localhost:${site.port}`], dictation: false, publicAccess: true };
}

async function publish(stack: BusinessStack, site: DemoSite, assistantID: string): Promise<void> {
  const path = appearancePath(assistantID);
  const current = await send<Appearance>(stack.server, { method: "GET", path }, 200, `Reading the look of ${site.name}`);
  const look = { ...defaultPresentation(site.name), ...site.business.pack.public.look, ...site.look, locale: "auto" as const };
  const drafted = await send<Appearance>(stack.server, { method: "PUT", path, body: { ifUpdatedAt: current.updatedAt, draft: look } }, 200, `Saving the look of ${site.name}`);
  await send(stack.server, { method: "POST", path: `${path}/publish`, body: { ifUpdatedAt: drafted.updatedAt } }, 200, `Publishing the look of ${site.name}`);
}

async function replaceKnowledge(stack: BusinessStack, site: DemoSite, assistantID: string, directory: URL): Promise<void> {
  const base = `/v1/assistants/${assistantID}/knowledge-base`;
  const { files } = await send<{ files: { fileID: string }[] }>(stack.server, { method: "GET", path: base }, 200, "Reading the Knowledge Base");
  for (const file of files) {
    const answer = await stack.server.request({ method: "DELETE", path: `${base}/files/${file.fileID}` });
    if (!(answer instanceof Response) || !answer.ok) {
      throw new Error(`Removing a file of ${site.name} failed`);
    }
  }
  await uploadKnowledge(stack.server, assistantID, directory);
}

/*
 * Creates or refreshes both Assistants of one example business. The revision
 * is a digest of everything that comes from the code, so a restart changes
 * nothing that a Member edited in the Console unless the example itself
 * changed.
 */
export async function ensureBusiness(stack: BusinessStack, site: DemoSite, known: Partial<BusinessState> | undefined, knowledge: URL): Promise<BusinessState> {
  const { pack, name } = site.business;
  const open = publicDocument(stack, site, publicAssistantOf(pack, site.name));
  const staff = { ...staffAssistantOf(pack, name), model: stack.model, limits, retentionMinutes: 43_200, allowedOrigins: [`http://localhost:${site.port}`], dictation: false };
  const revision = createHash("sha256").update(JSON.stringify([open, staff, site.look, site.knowledge])).digest("hex").slice(0, 16);
  if (known?.revision === revision) {
    return known as BusinessState;
  }
  const state: Partial<BusinessState> = { ...known };
  const write = async (assistantID: string | undefined, document: Record<string, unknown>, access: string, what: string) => {
    if (assistantID) {
      await send(stack.server, { method: "PUT", path: `/v1/assistants/${assistantID}`, body: document }, 200, `Updating ${what}`);
      return assistantID;
    }
    return (await send<StoredAssistant>(stack.server, { method: "POST", path: "/v1/assistants", body: { ...document, access } }, 201, `Creating ${what}`)).assistantID;
  };
  state.publicAssistantID = await write(known?.publicAssistantID, open, "noBackend", `the public Assistant of ${site.name}`);
  state.staffAssistantID = await write(known?.staffAssistantID, staff, "endUser", `the staff Assistant of ${name}`);
  await replaceKnowledge(stack, site, state.publicAssistantID, knowledge);
  await publish(stack, site, state.publicAssistantID);
  state.installationID ??= (await send<Installation>(stack.server, { method: "POST", path: installationsPath, body: { assistantID: state.publicAssistantID, siteOrigin: `http://localhost:${site.port}` } }, 201, `Creating the installation of ${site.name}`)).installationID;
  if (!state.keyID) {
    Object.assign(state, await registerKey(stack, state.staffAssistantID, name));
  }
  return { ...state, revision } as BusinessState;
}

/* Data kept from an older version of the example lacks fields that the pages now read, so the example starts over. */
function stillFits(stored: EngineState, seeded: Collections): boolean {
  return Object.entries(seeded).every(([collection, records]) => {
    const kept = stored.data[collection];
    return kept !== undefined && Object.keys(records[0] ?? {}).every((field) => kept.every((record) => field in record));
  });
}

function linkMemory(path: string): LinkMemory {
  const [tied, unsettled] = [`${path}-tied`, `${path}-pending`];
  let pending: PendingChange | undefined;
  if (existsSync(unsettled)) {
    pending = JSON.parse(readFileSync(unsettled, "utf8")) as PendingChange;
  }
  return {
    before: existsSync(tied),
    remember: () => writeFileSync(tied, ""),
    pending,
    keep: (next) => {
      if (next) {
        writeFileSync(unsettled, JSON.stringify(next));
      } else {
        rmSync(unsettled, { force: true });
      }
    },
  };
}

export async function startBusiness(stack: BusinessStack, site: DemoSite, state: BusinessState, snippet: string): Promise<Server> {
  const path = `${stack.directory}business-${stack.name}-${site.key}.json`;
  let stored: EngineState | undefined;
  if (existsSync(path)) {
    stored = JSON.parse(readFileSync(path, "utf8")) as EngineState;
  }
  if (stored && !stillFits(stored, site.business.seed(new Date()))) {
    copyFileSync(path, `${path}.before`);
    process.stdout.write(`${site.name} starts over with new example data. The former data is in ${path}.before\n`);
    stored = undefined;
  }
  const engine = createEngine(site.business, stored, (next) => writeFileSync(path, JSON.stringify(next)));
  let link: ShopLink | undefined;
  if (stack.shopAddress && site.key === "f8") {
    link = await linkShop(engine, stack.shopAddress, linkMemory(`${stack.directory}business-${stack.name}-${site.key}`));
  }
  const post = createPostman(engine, { name: site.business.name, address: site.mailbox }, mailboxAddress);
  const deliver = async () => {
    if (link?.tied()) {
      await post(isAnswer);
      return;
    }
    await post();
  };
  const signing: StaffSigning = { keyID: state.keyID, assistantID: state.staffAssistantID, privateKey: state.privateKey };
  const names = (levels: string[]) => site.business.pack.public.tools.filter((tool) => levels.includes(tool.level)).map((tool) => tool.name).join(" ");
  const tools = `<script defer src="/office/site.js" data-base="/office/api" data-reads="${names(["read"])}" data-requests="${names(["request"])}" data-follows="requestAppointment cancelAppointment"></script>`;
  return serveSite(site, { snippet: `${snippet}\n${tools}`, officeDirectory: `${await officeBuilt()}/`, connector: { engine, link, deliver, signing, secret: stack.secret, serviceURL: stack.serviceURL } });
}

let building: Promise<string> | undefined;

function officeBuilt(): Promise<string> {
  building ??= buildOffice();
  return building;
}
