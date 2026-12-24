import { defaultPresentation, presentationSchema } from "@usewisp/embed-protocol/installation";
import type { Presentation } from "@usewisp/embed-protocol/installation";
import { publicAssistantOf, staffAssistantOf } from "@wisp-embed/connector/pack";
import type { StarterPack } from "@wisp-embed/connector/pack";
import { z } from "zod";
import type { Assistant, AssistantDocument } from "./assistantForm.js";
import { hostOf } from "./connectRequest.js";
import { inHouseLook } from "./houseLook.js";
import type { House } from "./houseLook.js";
import { withHouseRules, withoutHouseRules } from "./houseRules.js";
import type { ConnectRequest } from "./connectRequest.js";
import type { ManagementAPI } from "./managementAPI.js";
import { otherSitesOf, valueOf } from "./siteInstallations.js";
import type { KeptSite } from "./siteInstallations.js";
import { inColor } from "./siteLook.js";

export type Choice = "keep" | "new";

/** What exists already, so that a second try goes on from there instead of creating everything again. */
export interface Made {
  choice?: Choice;
  before?: string[];
  names?: { open: string; staff: string };
  publicAssistantID?: string;
  staffAssistantID?: string;
  replacedFiles?: string[];
  files?: number;
  published?: true;
  installationID?: string;
  keyID?: string;
}

const maxFiles = 50;
const contentSchema = z.object({ files: z.array(z.object({ name: z.string().min(1).max(200), content: z.string().min(1).max(1_000_000) })).max(maxFiles) });

const shared = { imageBytes: 2 * 1024 * 1024, imagesPerMessage: 0, documentsPerMessage: 0 };
export const publicLimits = { tokensPerEndUserPerDay: 300_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 2_000_000, tokensPerMonth: 20_000_000, concurrentTurns: 10 };
const staffLimits = { tokensPerEndUserPerDay: 3_000_000, concurrentTurnsPerEndUser: 2, tokensPerMonth: 30_000_000 };
const retentionMinutes = 30 * 24 * 60;
const maxNameCharacters = 100;
const maxKeyNameCharacters = 80;

/*
 * An estimate, not a measure: 4 questions, each read by the model twice
 * because a tool answers in between, at about 5,000 tokens for the
 * instructions, the tools, the page, the passages found and the answer.
 */
export const tokensPerConversation = 4 * 2 * 5_000;

export function conversationsIn(tokens: number): number {
  return Math.max(1, Math.round(tokens / tokensPerConversation));
}

/*
 * Gives the Assistant of this name that did not exist before this request, or
 * creates it. An answer that never arrived is found again this way, even
 * after a reload, instead of creating a second one.
 */
async function assistantOnce(api: ManagementAPI, document: AssistantDocument, before: string[]): Promise<string> {
  const find = async () => valueOf(await api.listAssistants()).find((assistant) => !before.includes(assistant.assistantID) && assistant.document.name === document.name)?.assistantID;
  const known = await find();
  if (known) {
    return known;
  }
  const created = await api.createAssistant(document);
  if (created.kind === "unknown") {
    const found = await find();
    if (found) {
      return found;
    }
  }
  return valueOf(created).assistantID;
}

/*
 * Brings an Assistant of an earlier connection up to date with the current
 * pack: its prompt and Client Tools. Everything else that a Member may have
 * set stays: name, model, limits, retention and public access.
 */
async function assistantKept(api: ManagementAPI, assistantID: string, fresh: AssistantDocument, siteOrigin: string): Promise<string> {
  const current = valueOf(await api.readAssistant(assistantID));
  const allowedOrigins = [...new Set([...current.document.allowedOrigins, siteOrigin])];
  valueOf(await api.replaceAssistant(assistantID, { ...current.document, prompt: fresh.prompt, clientTools: fresh.clientTools, allowedOrigins }, current.updatedAt));
  return assistantID;
}

async function installationOnce(api: ManagementAPI, assistantID: string, siteOrigin: string): Promise<string> {
  const known = valueOf(await api.listInstallations()).installations.find((entry) => entry.assistantID === assistantID && entry.siteOrigin === siteOrigin);
  if (known) {
    return known.installationID;
  }
  return valueOf(await api.createInstallation({ assistantID, siteOrigin })).installationID;
}

/** Names that tell the two Assistants, the sites and earlier connections apart. */
export function namesFor(pack: StarterPack, siteOrigin: string, assistants: Assistant[]): { open: string; staff: string } {
  const taken = assistants.map((assistant) => assistant.document.name);
  const host = hostOf(siteOrigin);
  const named = (name: string, people: string) => {
    const full = (ending: string) => `${`${name} for ${people} · ${host}`.slice(0, maxNameCharacters - ending.length)}${ending}`;
    const free = Array.from({ length: taken.length + 1 }, (_, index) => {
      if (index === 0) {
        return full("");
      }
      return full(` (${index + 1})`);
    });
    return free.find((candidate) => !taken.includes(candidate)) ?? full("");
  };
  return { open: named(pack.public.name, "visitors"), staff: named(pack.staff.name, "the team") };
}

export function keyNameFor(request: Pick<ConnectRequest, "siteName" | "siteOrigin">): string {
  const host = hostOf(request.siteOrigin).slice(-(maxKeyNameCharacters / 2));
  return `${request.siteName.slice(0, maxKeyNameCharacters - host.length - 3)} · ${host}`;
}

function documentsOf(pack: StarterPack, request: ConnectRequest, model: string, names: { open: string; staff: string }, house?: House): { open: AssistantDocument; staff: AssistantDocument } {
  const common = { model, retentionMinutes, allowedOrigins: [request.siteOrigin], dictation: false };
  const [open, staff] = [publicAssistantOf(pack, request.siteName), staffAssistantOf(pack, request.siteName)];
  const ruled = <T extends { prompt: { template: string } }>(assistant: T, rules = ""): T => ({ ...assistant, prompt: { ...assistant.prompt, template: withHouseRules(assistant.prompt.template, rules) } });
  const tokensPerMonth = house?.style.siteTokensPerMonth ?? publicLimits.tokensPerMonth;
  const visitorLimits = { ...publicLimits, tokensPerMonth, tokensPerDay: Math.min(publicLimits.tokensPerDay, tokensPerMonth), tokensPerEndUserPerDay: Math.min(publicLimits.tokensPerEndUserPerDay, tokensPerMonth) };
  return {
    open: { ...ruled(open, house?.style.visitorRules), ...common, name: names.open, access: "noBackend", publicAccess: false, limits: { ...shared, ...visitorLimits } },
    staff: { ...ruled(staff, house?.style.staffRules), ...common, name: names.staff, access: "endUser", limits: { ...shared, ...staffLimits } },
  };
}

/** The Assistants whose instructions are not those of the current pack: an older version wrote them, or a Member did. */
export function rewrittenBy(pack: StarterPack, request: ConnectRequest, kept: KeptSite): Assistant[] {
  const fresh = documentsOf(pack, request, "", { open: "", staff: "" });
  const differs = (assistant: Assistant, document: AssistantDocument) => withoutHouseRules(assistant.document.prompt.template).trimEnd() !== document.prompt.template.trimEnd();
  const rewritten = [kept.open].filter((assistant) => differs(assistant, fresh.open));
  if (kept.staff && differs(kept.staff, fresh.staff)) {
    rewritten.push(kept.staff);
  }
  return rewritten;
}

async function readContent(address: string): Promise<z.infer<typeof contentSchema>["files"]> {
  try {
    const answer = await fetch(address, { credentials: "omit", referrerPolicy: "no-referrer" });
    return contentSchema.parse(await answer.json()).files;
  } catch {
    throw new Error("Wisp could not read the public pages of your site. Check that the site is online, then try again.");
  }
}

const seriesOf = (name: string) => /^(.+)-\d+\.md$/.exec(name)?.[1];

/*
 * Puts the public pages of the site in the Knowledge Base. The files that
 * were there before this request are replaced when they have the same name,
 * and removed when they belong to a numbered series that became shorter. The
 * files that a Member added stay.
 */
async function writeContent(api: ManagementAPI, assistantID: string, files: { name: string; content: string }[], replaced: string[]): Promise<void> {
  const present = valueOf(await api.listFiles(assistantID)).files;
  const old = present.filter((file) => replaced.includes(file.fileID));
  const written = new Set(present.filter((file) => !replaced.includes(file.fileID)).map((file) => file.name));
  const remove = async (gone: typeof old) => {
    for (const file of gone) {
      valueOf(await api.deleteFile(assistantID, file.fileID));
    }
  };
  for (const file of files) {
    await remove(old.filter((entry) => entry.name === file.name));
    if (!written.has(file.name)) {
      valueOf(await api.uploadFile(assistantID, crypto.randomUUID(), { name: file.name, mediaType: "text/markdown", content: file.content }));
    }
  }
  const series = new Set(files.map((file) => seriesOf(file.name)));
  await remove(old.filter((entry) => seriesOf(entry.name) && series.has(seriesOf(entry.name)) && !files.some((file) => file.name === entry.name)));
}

async function publishLook(api: ManagementAPI, assistantID: string, look: Presentation): Promise<void> {
  const current = valueOf(await api.readAppearance(assistantID));
  const saved = valueOf(await api.saveAppearance(assistantID, look, current.updatedAt));
  valueOf(await api.publishAppearance(assistantID, saved.updatedAt));
}

function firstLook(pack: StarterPack, request: ConnectRequest, house: House | undefined): Presentation {
  let { locale }: { locale: Presentation["locale"] } = request;
  if (Object.keys(pack.public.look.translations ?? {}).length > 0) {
    locale = "auto";
  }
  const look = inHouseLook(presentationSchema.parse({ ...defaultPresentation(request.siteName), ...pack.public.look, helpURL: request.helpURL, locale }), house?.look);
  if (request.accent === undefined || (house?.look && !house.style.siteColors)) {
    return look;
  }
  return inColor(look, request.accent);
}

export interface Preparation {
  api: ManagementAPI;
  pack: StarterPack;
  request: ConnectRequest;
  model: string;
  /** The Assistants to go on with, or none to create new ones. */
  kept: KeptSite | undefined;
  house: House | undefined;
}

/*
 * Creates everything a connected site needs, or brings what it already has
 * up to date, except the key that a Member approves afterwards. A new public
 * Assistant has public access off, and a kept one stays as it was. keep is
 * called after each step with what exists so far.
 */
export async function prepareSite({ api, pack, request, model, kept, house }: Preparation, known: Made, keep: (made: Made) => void): Promise<void> {
  let made = { ...known };
  const remember = (step: Made) => {
    made = { ...made, ...step };
    keep(made);
  };
  if (!made.before) {
    const assistants = valueOf(await api.listAssistants());
    remember({ before: assistants.map((assistant) => assistant.assistantID), names: namesFor(pack, request.siteOrigin, assistants) });
  }
  const { before = [], names = namesFor(pack, request.siteOrigin, []) } = made;
  const documents = documentsOf(pack, request, model, names, house);
  const assistantFrom = (assistant: Assistant | undefined, document: AssistantDocument) => {
    if (assistant) {
      return assistantKept(api, assistant.assistantID, document, request.siteOrigin);
    }
    return assistantOnce(api, document, before);
  };
  if (!made.publicAssistantID) {
    remember({ publicAssistantID: await assistantFrom(kept?.open, documents.open) });
  }
  if (!made.staffAssistantID) {
    remember({ staffAssistantID: await assistantFrom(kept?.staff, documents.staff) });
  }
  const { publicAssistantID = "" } = made;
  if (made.files === undefined) {
    const files = await readContent(request.contentURL);
    if (!made.replacedFiles) {
      remember({ replacedFiles: valueOf(await api.listFiles(publicAssistantID)).files.map((file) => file.fileID) });
    }
    await writeContent(api, publicAssistantID, files, made.replacedFiles ?? []);
    remember({ files: files.length });
  }
  if (!made.published) {
    if (!kept || !valueOf(await api.readAppearance(publicAssistantID)).published) {
      await publishLook(api, publicAssistantID, firstLook(pack, request, house));
    }
    remember({ published: true });
  }
  if (!made.installationID) {
    remember({ installationID: kept?.installation.installationID ?? (await installationOnce(api, publicAssistantID, request.siteOrigin)) });
  }
}

/*
 * Revokes the keys that earlier connections of this site left on the staff
 * Assistant. When the Assistant also serves other sites, only the keys that
 * carry the name of this one go.
 */
async function revokeFormerKeys(api: ManagementAPI, request: ConnectRequest, connected: { staffAssistantID: string; keyID: string }): Promise<void> {
  const [keys, staff] = await Promise.all([api.listBackOfficeKeys().then(valueOf), api.readAssistant(connected.staffAssistantID).then(valueOf)]);
  const onlyThisSite = staff.document.allowedOrigins.every((origin) => origin === request.siteOrigin);
  const former = keys.filter((key) => key.assistantID === connected.staffAssistantID && key.keyID !== connected.keyID && (onlyThisSite || key.name === keyNameFor(request)));
  for (const key of former) {
    const revoked = await api.revokeBackOfficeKey(key.keyID);
    if (revoked.kind !== "refused" || revoked.status !== 404) {
      valueOf(revoked);
    }
  }
}

/*
 * Ends the connection: public access, then the installation, then the
 * former keys. Every step can run again. The shop itself decides who sees
 * the Assistant and starts with its own people, so public access goes on. It
 * stays as it is for an Assistant that was kept where visitors would notice:
 * on a shop that already shows it, or when another site shows the same one.
 */
export async function finishSite(api: ManagementAPI, request: ConnectRequest, made: Made, connected: { installationID: string; staffAssistantID: string; keyID: string }): Promise<void> {
  const publicAssistantID = made.publicAssistantID ?? "";
  const { installations } = valueOf(await api.listInstallations());
  const installation = installations.find((entry) => entry.installationID === connected.installationID);
  const elsewhere = otherSitesOf(installations, { installationID: connected.installationID, assistantID: publicAssistantID }).length > 0;
  const current = valueOf(await api.readAssistant(publicAssistantID));
  const isUnseen = made.choice === "new" || (!request.shown && !elsewhere);
  if (current.document.publicAccess !== true && isUnseen) {
    valueOf(await api.setPublicAccess(publicAssistantID, true, current.updatedAt));
  }
  if (installation && !installation.active && (made.choice === "new" || !request.shown)) {
    valueOf(await api.setInstallationActive(connected.installationID, true));
  }
  await revokeFormerKeys(api, request, connected);
}
