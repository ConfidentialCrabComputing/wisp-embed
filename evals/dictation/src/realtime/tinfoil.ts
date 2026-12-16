import { EnclaveHTTPClient, RouterHTTPClient, findTinfoilError } from "tinfoil";
import { OpenAIClient, createRealtimeWebSocket } from "tinfoil/openai";
import { z } from "zod";
import { RealtimeError } from "./protocol.js";
import type { RealtimeErrorKind, RealtimeSocket } from "./protocol.js";

const reportSchema = z.object({
  steps: z.array(z.object({ layer: z.string(), status: z.string() })),
  verified_facts: z.object({
    config_repo: z.string(),
    code_digest: z.string(),
    code_tag: z.string().optional(),
    enclave_measurement: z.object({ platform: z.string() }).loose(),
    freshness_expires_at: z.string().optional(),
  }),
  metadata: z.object({ verified_at: z.string(), host: z.string().optional(), verifier: z.object({ name: z.string(), version: z.string() }).optional() }),
});

const factsSchema = z.object({ config_repo: z.string(), code_digest: z.string(), code_tag: z.string().optional() });

export interface RouterVerification {
  host: string;
  steps: { layer: string; status: string }[];
  configRepo: string;
  codeTag: string | null;
  codeDigest: string;
  platform: string;
  freshnessExpiresAt: string | null;
  verifiedAt: string;
  verifier: string;
}

export interface OpenedSocket {
  socket: RealtimeSocket;
  invokedAt: number;
  openedAt: Promise<number>;
}

export interface TinfoilConnection {
  verification: RouterVerification;
  verifyMs: number;
  open: () => Promise<OpenedSocket>;
  reverify: () => Promise<RouterVerification>;
  close: () => Promise<void>;
}

export interface TinfoilSettings {
  apiKey: string;
  model: string;
  routerRepo: string;
  now: () => number;
}

export function classifyTinfoilError(error: unknown): RealtimeErrorKind {
  if (findTinfoilError(error)?.category === "attestation") {
    return "verification";
  }
  return "network";
}

export function redactedVerification(report: unknown): RouterVerification {
  const parsed = reportSchema.parse(JSON.parse(JSON.stringify(report)));
  const facts = parsed.verified_facts;
  return {
    host: parsed.metadata.host ?? "unknown",
    steps: parsed.steps,
    configRepo: facts.config_repo,
    codeTag: facts.code_tag ?? null,
    codeDigest: facts.code_digest,
    platform: facts.enclave_measurement.platform,
    freshnessExpiresAt: facts.freshness_expires_at ?? null,
    verifiedAt: parsed.metadata.verified_at,
    verifier: `${parsed.metadata.verifier?.name ?? "unknown"} ${parsed.metadata.verifier?.version ?? ""}`.trim(),
  };
}

export function routerCheck(routerRepo: string): (facts: unknown) => void {
  return (facts) => {
    const parsed = factsSchema.parse(JSON.parse(JSON.stringify(facts)));
    if (parsed.config_repo !== routerRepo) {
      throw new Error(`The router runs ${parsed.config_repo}, not the preregistered ${routerRepo}`);
    }
  };
}

/*
 * Verifies Tinfoil's inference router before returning, and refuses a router
 * whose verified config repository is not the preregistered one inside the
 * SDK's own verification, so no key or socket of a rejected router is ever
 * used. open() starts a realtime WebSocket pinned to that router's attested
 * TLS key: the router, not the model enclave behind it, is what the pin
 * proves. The key is sent only after verification passed.
 */
export async function connectTinfoil(settings: TinfoilSettings): Promise<TinfoilConnection> {
  const startedAt = settings.now();
  let router: RouterHTTPClient;
  try {
    router = await RouterHTTPClient.create({ verificationCheck: routerCheck(settings.routerRepo) });
  } catch (error) {
    throw new RealtimeError(classifyTinfoilError(error), `The router failed verification: ${String(error)}`);
  }
  const verifyMs = settings.now() - startedAt;
  const client = new OpenAIClient(router, { apiKey: settings.apiKey, maxRetries: 0 });
  const current = () => redactedVerification(router.currentVerification());
  const initial = current();
  return {
    verification: initial,
    verifyMs,
    open: async () => {
      const invokedAt = settings.now();
      const session = await createRealtimeWebSocket(client, { model: settings.model }).catch((error: unknown) => {
        throw new RealtimeError(classifyTinfoilError(error), `The realtime socket did not open: ${String(error)}`);
      });
      session.on("error", () => undefined);
      const ws = session.socket;
      const now = current();
      if (now.codeDigest !== initial.codeDigest) {
        ws.close(1000);
        throw new RealtimeError("verification", `The router changed from ${initial.codeDigest} to ${now.codeDigest} during the run`);
      }
      const openedAt = new Promise<number>((resolve, reject) => {
        ws.once("open", () => resolve(settings.now()));
        ws.once("close", () => reject(new Error("closed before open")));
      });
      openedAt.catch(() => undefined);
      const socket: RealtimeSocket = {
        send: (text) => ws.send(text),
        onMessage: (listener) => ws.on("message", (data: Buffer) => listener(data.toString("utf8"))),
        onClose: (listener) => ws.on("close", (code: number, reason: Buffer) => listener(code, reason.toString("utf8"))),
        onError: (listener) => ws.on("error", listener),
        close: () => ws.close(1000),
      };
      return { socket, invokedAt, openedAt };
    },
    reverify: async () => redactedVerification(await router.reverify()),
    close: () => router.close(),
  };
}

export async function verifyEnclavePin(host: string, repo: string): Promise<void> {
  const enclave = await EnclaveHTTPClient.create(host, { kind: "repoPin", repo });
  await enclave.close();
}
