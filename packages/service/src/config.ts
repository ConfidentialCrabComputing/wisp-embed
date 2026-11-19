import { fileURLToPath } from "node:url";
import { z } from "zod";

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
    rootKey: values.ROOT_KEY,
    operatorToken: values.OPERATOR_TOKEN,
  };
}
