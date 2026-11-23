import { fileURLToPath } from "node:url";
import { z } from "zod";
import { defaultChannelLimits } from "./channelRoutes.js";
import type { ChannelLimits } from "./channelRoutes.js";

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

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
  };
}
