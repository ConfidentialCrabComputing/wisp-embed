import { defaultOrganizationRequestAttempts } from "./organizationRequests.js";
import { defaultBrowserTokenIssuance } from "./issuanceGate.js";
import type { BrowserTokenIssuance } from "./issuanceGate.js";
import type { OrganizationRequestAttempts } from "./organizationRequests.js";
import { fileURLToPath } from "node:url";
import { toEd25519PublicKeyPem } from "@usewisp/attestation-schema";
import { z } from "zod";
import { uuidSchema } from "./fieldSchemas.js";
import { defaultChannelLimits } from "./channelRoutes.js";
import type { ChannelLimits } from "./channelRoutes.js";
import { embeddingModelID } from "./onnxEmbedder.js";
import type { ProxyAttestationSettings } from "./proxyAttestation.js";

export const turnMaxMs = 300_000;

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

const runtimePinsURL = "https://pins.usewisp.io/signed-pins.json";

const runtimePinsPublicKey = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAZEnCiKij/IfKa94PEzg3CCtzPfAIwpeY12olOoR76Js=\n-----END PUBLIC KEY-----\n";

const phalaPCCSURL = "https://pccs.phala.network/tdx/certification/v4";

export const defaultEmbeddingModelDirectory = fileURLToPath(new URL(`../models/${embeddingModelID}`, import.meta.url));

const maxAttestationIntervalMs = 900_000;

function isRemote(value: string): boolean {
  return URL.canParse(value) && !loopbackHosts.has(new URL(value).hostname);
}

function verifiesDatabaseCertificate(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }
  const modes = new URL(value).searchParams.getAll("sslmode");
  return modes.length === 1 && modes[0] === "verify-full";
}

const pinsPublicKey =z.string().transform((value, context) => {
  try {
    return toEd25519PublicKeyPem(value);
  } catch {
    context.addIssue({ code: "custom", message: "must be an Ed25519 public key" });
    return z.NEVER;
  }
});

function isSafeEndpoint(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  if (url.search || url.hash || url.username || url.password) {
    return false;
  }
  return url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname));
}

const endpoint = z
  .url()
  .refine(isSafeEndpoint, { message: "must be https (http only on loopback), without query, fragment or credentials" })
  .transform((value) => value.replace(/\/$/, ""));

function isSafeOrigin(url: URL): boolean {
  return url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname));
}

const consoleOrigins = z.string().transform((value, context) => {
  const origins = value.split(",").map((origin) => origin.trim()).filter(Boolean);
  if (origins.length === 0 || origins.some((origin) => !URL.canParse(origin) || new URL(origin).origin !== origin || !isSafeOrigin(new URL(origin)))) {
    context.addIssue({ code: "custom", message: "must be comma-separated https origins (http only on loopback)" });
    return z.NEVER;
  }
  return new Set(origins);
});

export interface TranscriptionModel {
  modelID: string;
  provider: string;
  upstreamModel: string;
}

export interface TranscriptionSettings extends TranscriptionModel {
  timeoutMs: number;
}

function checkPasskeySettings(rpID: string | undefined, origins: ReadonlySet<string> | undefined, context: z.RefinementCtx): void {
  if ((rpID === undefined) !== (origins === undefined)) {
    context.addIssue({ code: "custom", path: ["PASSKEY_RP_ID"], message: "PASSKEY_RP_ID and PASSKEY_ORIGINS go together" });
    return;
  }
  for (const origin of origins ?? []) {
    if (new URL(origin).hostname !== rpID) {
      context.addIssue({ code: "custom", path: ["PASSKEY_ORIGINS"], message: `${origin} is not on PASSKEY_RP_ID: the Console asks the browser for passkeys of its own hostname` });
    }
  }
}

const transcriptionModel = z.string().transform((value, context): TranscriptionModel => {
  const [modelID = "", provider = "", upstreamModel = "", ...rest] = value.split(",").map((part) => part.trim());
  if (modelID === "" || provider === "" || upstreamModel === "" || rest.length > 0) {
    context.addIssue({ code: "custom", message: "TRANSCRIPTION_MODEL is <proxy model id>,<provider>,<upstream model>" });
    return z.NEVER;
  }
  return { modelID, provider, upstreamModel };
});

const environmentSchema = z.object({
  HOST: z.string().min(1).default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  DATABASE_URL: z.string().min(1),
  PROXY_URL: endpoint,
  MODEL_CATALOGUE_PATH: z.string().min(1).default(fileURLToPath(new URL("../catalogue.json", import.meta.url))),
  PROXY_SERVICE_CREDENTIAL: z
    .string()
    .regex(/^[\x21-\x7e]{32,}$/)
    .refine((credential) => !credential.includes(".")),
  STALL_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  RETENTION_SWEEP_MS: z.coerce.number().int().positive().default(60_000),
  MAX_CHANNELS: z.coerce.number().int().positive().default(defaultChannelLimits.maxChannels),
  MAX_OPEN_RESPONSES: z.coerce.number().int().positive().default(defaultChannelLimits.maxOpenResponses),
  MAX_PENDING_UPLOADS: z.coerce.number().int().positive().default(defaultChannelLimits.maxPendingUploads),
  MAX_SMALL_PENDING_UPLOADS: z.coerce.number().int().positive().default(defaultChannelLimits.maxSmallPendingUploads),
  HANDSHAKES_PER_SECOND: z.coerce.number().positive().default(defaultChannelLimits.handshakesPerSecond),
  HANDSHAKE_BURST: z.coerce.number().int().positive().default(defaultChannelLimits.handshakeBurst),
  MAX_PENDING_QUOTES: z.coerce.number().int().positive().default(defaultChannelLimits.maxPendingQuotes),
  BROWSER_MINTS_PER_CHANNEL_PER_SECOND: z.coerce.number().positive().default(defaultBrowserTokenIssuance.perChannel.perSecond),
  BROWSER_MINT_CHANNEL_BURST: z.coerce.number().int().positive().default(defaultBrowserTokenIssuance.perChannel.burst),
  BROWSER_MINTS_PER_SECOND: z.coerce.number().positive().default(defaultBrowserTokenIssuance.global.perSecond),
  BROWSER_MINT_BURST: z.coerce.number().int().positive().default(defaultBrowserTokenIssuance.global.burst),
  BROWSER_MINTS_PER_ASSISTANT_PER_SECOND: z.coerce.number().positive().default(defaultBrowserTokenIssuance.perAssistant.perSecond),
  BROWSER_MINT_ASSISTANT_BURST: z.coerce.number().int().positive().default(defaultBrowserTokenIssuance.perAssistant.burst),
  DSTACK_ENDPOINT: z.string().min(1).optional(),
  DSTACK_SIMULATOR_ENDPOINT: z.string().optional(),
  ROOT_KEY_SOURCE: z.enum(["env", "dstack"]).default("env"),
  ROOT_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .transform((value) => Buffer.from(value, "hex"))
    .optional(),
  SILENT_MODE: z.enum(["on", "off"]).default("off"),
  OPERATOR_TOKEN: z.string().min(32).optional(),
  PROXY_ATTESTATION: z.enum(["on", "off"]).default("on"),
  PROXY_PINS_URL: endpoint.default(runtimePinsURL),
  PROXY_PINS_PUBLIC_KEY: pinsPublicKey.default(runtimePinsPublicKey),
  PCCS_URL: endpoint.default(phalaPCCSURL),
  PROXY_ATTESTATION_INTERVAL_MS: z.coerce.number().int().positive().max(maxAttestationIntervalMs).default(maxAttestationIntervalMs),
  PROXY_ATTESTATION_RETRY_MS: z.coerce.number().int().positive().default(30_000),
  EMBEDDING_MODEL_DIR: z.string().min(1).default(defaultEmbeddingModelDirectory),
  KNOWLEDGE_MIN_SCORE: z.coerce.number().min(-1).max(1).default(0.82),
  KNOWLEDGE_CACHE_BYTES: z.coerce.number().int().positive().default(512 * 1024 * 1024),
  TRANSCRIPTION_MODEL: transcriptionModel.default({ modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3" }),
  TRANSCRIPTION_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  REALTIME_TRANSCRIPTION_MODEL: transcriptionModel.default({ modelID: "voxtral-mini-4b-realtime", provider: "tinfoil", upstreamModel: "voxtral-mini-4b-realtime" }),
  MEMBER_JWT_ISSUER: z.url().refine(isSafeEndpoint, { message: "must be https (http only on loopback), without query, fragment or credentials" }).optional(),
  MEMBER_JWKS_URL: endpoint.optional(),
  MEMBER_JWT_AUDIENCE: z.string().min(1).optional(),
  CONSOLE_ORIGINS: consoleOrigins.optional(),
  OPERATOR_CLERK_ORGANIZATION_ID: z.string().regex(/^org_[A-Za-z0-9]+$/).optional(),
  PASSKEY_RP_ID: z.string().regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/, { message: "must be a lowercase hostname" }).optional(),
  PASSKEY_ORIGINS: consoleOrigins.optional(),
  SELF_SERVICE_MONTHLY_TOKENS: z.coerce.number().int().positive().max(1_000_000_000).optional(),
  PANEL_BASE_URL: endpoint.refine((value) => new URL(value).pathname === "/", { message: "must be an origin without a path" }).optional(),
  COPILOT_ORGANIZATION_ID: uuidSchema.optional(),
  COPILOT_ASSISTANT_ID: uuidSchema.optional(),
}).superRefine((values, context) => {
  if (values.PROXY_ATTESTATION === "off" && isRemote(values.PROXY_URL)) {
    context.addIssue({ code: "custom", path: ["PROXY_ATTESTATION"], message: "off only when PROXY_URL is on 127.0.0.1, localhost or [::1]" });
  }
  if (values.ROOT_KEY_SOURCE === "env" && values.ROOT_KEY === undefined) {
    context.addIssue({ code: "custom", path: ["ROOT_KEY"], message: "required unless ROOT_KEY_SOURCE is dstack" });
  }
  if (values.ROOT_KEY_SOURCE === "dstack") {
    const refused = { ROOT_KEY: values.ROOT_KEY, DSTACK_ENDPOINT: values.DSTACK_ENDPOINT, DSTACK_SIMULATOR_ENDPOINT: values.DSTACK_SIMULATOR_ENDPOINT };
    for (const [name, value] of Object.entries(refused)) {
      if (value !== undefined) {
        context.addIssue({ code: "custom", path: [name], message: "refused when ROOT_KEY_SOURCE is dstack" });
      }
    }
    if (!verifiesDatabaseCertificate(values.DATABASE_URL)) {
      context.addIssue({ code: "custom", path: ["DATABASE_URL"], message: "must carry sslmode=verify-full when ROOT_KEY_SOURCE is dstack" });
    }
    if (values.PROXY_ATTESTATION === "off") {
      context.addIssue({ code: "custom", path: ["PROXY_ATTESTATION"], message: "must be on when ROOT_KEY_SOURCE is dstack" });
    }
  }
  const memberSettings = { MEMBER_JWT_ISSUER: values.MEMBER_JWT_ISSUER, MEMBER_JWKS_URL: values.MEMBER_JWKS_URL, MEMBER_JWT_AUDIENCE: values.MEMBER_JWT_AUDIENCE, CONSOLE_ORIGINS: values.CONSOLE_ORIGINS };
  if (values.OPERATOR_CLERK_ORGANIZATION_ID !== undefined && Object.values(memberSettings).some((value) => value === undefined)) {
    context.addIssue({ code: "custom", path: ["OPERATOR_CLERK_ORGANIZATION_ID"], message: "needs the Member settings" });
  }
  if (Object.values(memberSettings).some((value) => value !== undefined)) {
    for (const [name, value] of Object.entries(memberSettings)) {
      if (value === undefined) {
        context.addIssue({ code: "custom", path: [name], message: "must be configured with the other Member settings" });
      }
    }
  }
  checkPasskeySettings(values.PASSKEY_RP_ID, values.PASSKEY_ORIGINS, context);
  if (values.SELF_SERVICE_MONTHLY_TOKENS !== undefined && (values.MEMBER_JWT_ISSUER === undefined || values.PASSKEY_RP_ID === undefined)) {
    context.addIssue({ code: "custom", path: ["SELF_SERVICE_MONTHLY_TOKENS"], message: "needs the Member and the passkey settings" });
  }
  checkCopilotSettings(values, context);
});

function checkCopilotSettings(values: { COPILOT_ORGANIZATION_ID?: string; COPILOT_ASSISTANT_ID?: string; MEMBER_JWT_ISSUER?: string }, context: z.RefinementCtx): void {
  const copilot = { COPILOT_ORGANIZATION_ID: values.COPILOT_ORGANIZATION_ID, COPILOT_ASSISTANT_ID: values.COPILOT_ASSISTANT_ID };
  if (Object.values(copilot).every((value) => value === undefined)) {
    return;
  }
  for (const [name, value] of Object.entries(copilot)) {
    if (value === undefined) {
      context.addIssue({ code: "custom", path: [name], message: "must be configured with the other Copilot setting" });
    }
  }
  if (values.MEMBER_JWT_ISSUER === undefined) {
    context.addIssue({ code: "custom", path: ["COPILOT_ASSISTANT_ID"], message: "needs the Member settings" });
  }
}

export interface ServiceConfig {
  host: string;
  port: number;
  databaseURL: string;
  proxyURL: string;
  modelCataloguePath: string;
  proxyServiceCredential: string;
  stallTimeoutMs: number;
  turnMaxMs: number;
  retentionSweepMs: number;
  channelLimits: ChannelLimits;
  dstackEndpoint: string | undefined;
  rootKey: Buffer | "dstack";
  silent?: boolean;
  operatorToken: string | undefined;
  proxyAttestation: ProxyAttestationSettings | "off";
  embeddingModelDirectory: string;
  knowledgeMinScore: number;
  knowledgeCacheBytes: number;
  transcription: TranscriptionSettings;
  realtimeTranscription: TranscriptionModel;
  memberAuth?: { issuer: string; jwksURL: string; audience: string; origins: ReadonlySet<string>; operatorOrganizationID?: string };
  organizationRequestAttempts: OrganizationRequestAttempts;
  browserTokenIssuance: BrowserTokenIssuance;
  passkeys?: { rpID: string; origins: string[] };
  copilot?: { organizationID: string; assistantID: string };
  panelBase?: string;
  selfServiceMonthlyTokens?: number;
}

function proxyAttestation(values: z.infer<typeof environmentSchema>): ProxyAttestationSettings | "off" {
  if (values.PROXY_ATTESTATION === "off") {
    return "off";
  }
  return {
    pinsURL: values.PROXY_PINS_URL,
    pinsPublicKey: values.PROXY_PINS_PUBLIC_KEY,
    pccsURL: values.PCCS_URL,
    intervalMs: values.PROXY_ATTESTATION_INTERVAL_MS,
    retryMs: values.PROXY_ATTESTATION_RETRY_MS,
  };
}

export function parseConfig(environment: Record<string, string | undefined>): ServiceConfig {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(`Invalid or missing environment variables: ${names.join(", ")}`);
  }
  const values = parsed.data;
  const config: ServiceConfig = {
    host: values.HOST,
    port: values.PORT,
    databaseURL: values.DATABASE_URL,
    proxyURL: values.PROXY_URL,
    modelCataloguePath: values.MODEL_CATALOGUE_PATH,
    proxyServiceCredential: values.PROXY_SERVICE_CREDENTIAL,
    stallTimeoutMs: values.STALL_TIMEOUT_MS,
    turnMaxMs,
    retentionSweepMs: values.RETENTION_SWEEP_MS,
    organizationRequestAttempts: defaultOrganizationRequestAttempts,
    browserTokenIssuance: {
      perChannel: { perSecond: values.BROWSER_MINTS_PER_CHANNEL_PER_SECOND, burst: values.BROWSER_MINT_CHANNEL_BURST },
      global: { perSecond: values.BROWSER_MINTS_PER_SECOND, burst: values.BROWSER_MINT_BURST },
      perAssistant: { perSecond: values.BROWSER_MINTS_PER_ASSISTANT_PER_SECOND, burst: values.BROWSER_MINT_ASSISTANT_BURST },
    },
    channelLimits: {
      maxChannels: values.MAX_CHANNELS,
      maxOpenResponses: values.MAX_OPEN_RESPONSES,
      maxPendingUploads: values.MAX_PENDING_UPLOADS,
      maxSmallPendingUploads: values.MAX_SMALL_PENDING_UPLOADS,
      handshakesPerSecond: values.HANDSHAKES_PER_SECOND,
      handshakeBurst: values.HANDSHAKE_BURST,
      maxPendingQuotes: values.MAX_PENDING_QUOTES,
    },
    dstackEndpoint: values.DSTACK_ENDPOINT,
    rootKey: values.ROOT_KEY ?? "dstack",
    operatorToken: values.OPERATOR_TOKEN,
    proxyAttestation: proxyAttestation(values),
    embeddingModelDirectory: values.EMBEDDING_MODEL_DIR,
    knowledgeMinScore: values.KNOWLEDGE_MIN_SCORE,
    knowledgeCacheBytes: values.KNOWLEDGE_CACHE_BYTES,
    transcription: { ...values.TRANSCRIPTION_MODEL, timeoutMs: values.TRANSCRIPTION_TIMEOUT_MS },
    realtimeTranscription: values.REALTIME_TRANSCRIPTION_MODEL,
  };
  if (values.PANEL_BASE_URL) {
    config.panelBase = values.PANEL_BASE_URL;
  }
  if (values.SELF_SERVICE_MONTHLY_TOKENS !== undefined) {
    config.selfServiceMonthlyTokens = values.SELF_SERVICE_MONTHLY_TOKENS;
  }
  if (values.SILENT_MODE === "on") {
    config.silent = true;
  }
  if (values.MEMBER_JWT_ISSUER && values.MEMBER_JWKS_URL && values.MEMBER_JWT_AUDIENCE && values.CONSOLE_ORIGINS) {
    config.memberAuth = { issuer: values.MEMBER_JWT_ISSUER, jwksURL: values.MEMBER_JWKS_URL, audience: values.MEMBER_JWT_AUDIENCE, origins: values.CONSOLE_ORIGINS, operatorOrganizationID: values.OPERATOR_CLERK_ORGANIZATION_ID };
  }
  if (values.PASSKEY_RP_ID && values.PASSKEY_ORIGINS) {
    config.passkeys = { rpID: values.PASSKEY_RP_ID, origins: [...values.PASSKEY_ORIGINS] };
  }
  if (values.COPILOT_ORGANIZATION_ID && values.COPILOT_ASSISTANT_ID) {
    config.copilot = { organizationID: values.COPILOT_ORGANIZATION_ID, assistantID: values.COPILOT_ASSISTANT_ID };
  }
  return config;
}
