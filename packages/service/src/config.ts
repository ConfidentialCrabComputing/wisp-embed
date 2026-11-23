import { fileURLToPath } from "node:url";
import { toEd25519PublicKeyPem } from "@confidentialcrabcomputing/attestation-schema";
import { z } from "zod";
import { defaultChannelLimits } from "./channelRoutes.js";
import type { ChannelLimits } from "./channelRoutes.js";
import { embeddingModelID } from "./onnxEmbedder.js";
import type { ProxyAttestationSettings } from "./proxyAttestation.js";

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

const runtimePinsURL = "https://pins.usewisp.io/signed-pins.json";

const runtimePinsPublicKey = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAZEnCiKij/IfKa94PEzg3CCtzPfAIwpeY12olOoR76Js=\n-----END PUBLIC KEY-----\n";

const phalaPCCSURL = "https://pccs.phala.network/tdx/certification/v4";

export const defaultEmbeddingModelDirectory = fileURLToPath(new URL(`../models/${embeddingModelID}`, import.meta.url));

const maxAttestationIntervalMs = 900_000;

function isRemote(value: string): boolean {
  return URL.canParse(value) && !loopbackHosts.has(new URL(value).hostname);
}

const pinsPublicKey = z.string().transform((value, context) => {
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

export interface TranscriptionModel {
  modelID: string;
  provider: string;
  upstreamModel: string;
}

export interface TranscriptionSettings extends TranscriptionModel {
  timeoutMs: number;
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
  OIDC_ISSUER: endpoint,
  OIDC_CLIENT_ID: z.string().min(1),
  PROXY_REFRESH_TOKEN: z.string().min(1),
  STALL_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  TURN_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),
  RETENTION_SWEEP_MS: z.coerce.number().int().positive().default(60_000),
  MAX_CHANNELS: z.coerce.number().int().positive().default(defaultChannelLimits.maxChannels),
  MAX_OPEN_RESPONSES: z.coerce.number().int().positive().default(defaultChannelLimits.maxOpenResponses),
  MAX_PENDING_UPLOADS: z.coerce.number().int().positive().default(defaultChannelLimits.maxPendingUploads),
  HANDSHAKES_PER_SECOND: z.coerce.number().positive().default(defaultChannelLimits.handshakesPerSecond),
  HANDSHAKE_BURST: z.coerce.number().int().positive().default(defaultChannelLimits.handshakeBurst),
  MAX_PENDING_QUOTES: z.coerce.number().int().positive().default(defaultChannelLimits.maxPendingQuotes),
  DSTACK_ENDPOINT: z.string().min(1).optional(),
  ROOT_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .transform((value) => Buffer.from(value, "hex")),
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
}).superRefine((values, context) => {
  if (values.PROXY_ATTESTATION === "off" && isRemote(values.PROXY_URL)) {
    context.addIssue({ code: "custom", path: ["PROXY_ATTESTATION"], message: "off only when PROXY_URL is on 127.0.0.1, localhost or [::1]" });
  }
});

export interface ServiceConfig {
  host: string;
  port: number;
  databaseURL: string;
  proxyURL: string;
  modelCataloguePath: string;
  oidcIssuer: string;
  oidcClientID: string;
  proxyRefreshToken: string;
  stallTimeoutMs: number;
  turnTimeoutMs: number;
  retentionSweepMs: number;
  channelLimits: ChannelLimits;
  dstackEndpoint: string | undefined;
  rootKey: Buffer;
  operatorToken: string | undefined;
  proxyAttestation: ProxyAttestationSettings | "off";
  embeddingModelDirectory: string;
  knowledgeMinScore: number;
  knowledgeCacheBytes: number;
  transcription: TranscriptionSettings;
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
  return {
    host: values.HOST,
    port: values.PORT,
    databaseURL: values.DATABASE_URL,
    proxyURL: values.PROXY_URL,
    modelCataloguePath: values.MODEL_CATALOGUE_PATH,
    oidcIssuer: values.OIDC_ISSUER,
    oidcClientID: values.OIDC_CLIENT_ID,
    proxyRefreshToken: values.PROXY_REFRESH_TOKEN,
    stallTimeoutMs: values.STALL_TIMEOUT_MS,
    turnTimeoutMs: values.TURN_TIMEOUT_MS,
    retentionSweepMs: values.RETENTION_SWEEP_MS,
    channelLimits: {
      maxChannels: values.MAX_CHANNELS,
      maxOpenResponses: values.MAX_OPEN_RESPONSES,
      maxPendingUploads: values.MAX_PENDING_UPLOADS,
      handshakesPerSecond: values.HANDSHAKES_PER_SECOND,
      handshakeBurst: values.HANDSHAKE_BURST,
      maxPendingQuotes: values.MAX_PENDING_QUOTES,
    },
    dstackEndpoint: values.DSTACK_ENDPOINT,
    rootKey: values.ROOT_KEY,
    operatorToken: values.OPERATOR_TOKEN,
    proxyAttestation: proxyAttestation(values),
    embeddingModelDirectory: values.EMBEDDING_MODEL_DIR,
    knowledgeMinScore: values.KNOWLEDGE_MIN_SCORE,
    knowledgeCacheBytes: values.KNOWLEDGE_CACHE_BYTES,
    transcription: { ...values.TRANSCRIPTION_MODEL, timeoutMs: values.TRANSCRIPTION_TIMEOUT_MS },
  };
}
