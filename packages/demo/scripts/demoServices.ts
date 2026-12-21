import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseConfig } from "../../service/src/config.js";
import {
  isTitleRequest,
  startFakeProxy,
} from "../../service/tests/helpers/fakeProxy.js";
import {
  serviceConfig,
  startTestService,
} from "../../service/tests/helpers/stack.js";
import type { ProxyModels } from "../../service/tests/helpers/catalogueFixture.js";
import { textReply } from "../../service/tests/helpers/tools.js";
import type { ChatRequest } from "../../service/tests/helpers/tools.js";
import type { DemoEnv } from "./demoEnv.js";
import { copilotMarker } from "../../console/src/copilotAssistant.js";
import { copilotResponder } from "./copilotResponder.js";
import { demoResponder, demoTitle } from "./demoResponder.js";

interface CopilotIDs {
  organizationID: string;
  assistantID: string;
}

export interface DemoService {
  url: string;
  operatorToken: string;
  withCopilot: (copilot: CopilotIDs) => Promise<void>;
  close: () => Promise<void>;
}

type RunningService = Awaited<ReturnType<typeof startTestService>>;

interface LoggedRecord {
  route: string;
  status?: number;
  outcome?: string;
}

const attestationRoute = "proxy attestation";

function reportFailures(record: LoggedRecord): void {
  if (record.status !== undefined && record.status >= 500 && record.route !== attestationRoute) {
    process.stderr.write(`service: ${JSON.stringify(record)}\n`);
  }
}

function isCopilot(request: ChatRequest): boolean {
  return String(request.messages[0]?.content ?? "").includes(copilotMarker);
}

function scriptedAnswer(request: ChatRequest) {
  try {
    if (isCopilot(request)) {
      return copilotResponder(request);
    }
    return demoResponder(request);
  } catch (error) {
    process.stderr.write(
      `The scripted model could not answer: ${String(error)}\n`,
    );
    return textReply("Sorry, the scripted demo model has no answer for that.");
  }
}

function memberAuthOf(env: DemoEnv) {
  return {
    issuer: env.MEMBER_JWT_ISSUER,
    jwksURL: env.MEMBER_JWKS_URL,
    audience: env.MEMBER_JWT_AUDIENCE,
    origins: new Set(env.CONSOLE_ORIGINS.split(",")),
    operatorOrganizationID: env.OPERATOR_CLERK_ORG || undefined,
  };
}

function passkeysOf(env: DemoEnv): { rpID: string; origins: string[] } {
  const consoleOrigins = env.CONSOLE_ORIGINS.split(",").map((origin) =>
    origin.trim(),
  );
  const rpID = new URL(consoleOrigins[0] ?? "").hostname;
  return {
    rpID,
    origins: consoleOrigins.filter(
      (origin) => new URL(origin).hostname === rpID,
    ),
  };
}

export async function startScriptedService(
  env: DemoEnv,
  databaseURL: string,
  port: number,
): Promise<DemoService> {
  const fake = await startFakeProxy();
  fake.set({
    models: JSON.parse(
      readFileSync(new URL("../proxyModels.json", import.meta.url), "utf8"),
    ) as ProxyModels,
    frameDelayMs: 28,
    responder: (request) => {
      if (isTitleRequest(JSON.stringify(request))) {
        fake.set({ titleDeltas: [demoTitle(request)] });
        return undefined;
      }
      return scriptedAnswer(request);
    },
  });
  const operatorToken = randomBytes(32).toString("hex");
  const config = serviceConfig(fake, {
    port,
    databaseURL,
    rootKey: randomBytes(32),
    operatorToken,
    cataloguePolicy: {
      defaultModelID: "scripted-demo",
      outputTokens: 4096,
      outputTokensByModel: {},
    },
    stallTimeoutMs: 30_000,
    turnMaxMs: 60_000,
    memberAuth: memberAuthOf(env),
    passkeys: passkeysOf(env),
  });
  let service: RunningService | undefined = await startTestService(
    config,
    reportFailures,
  ).catch(async (error: unknown) => {
    await fake.close();
    throw error;
  });
  return {
    url: service.url,
    operatorToken,
    withCopilot: async (copilot) => {
      const previous = service;
      service = undefined;
      await previous?.close();
      service = await startTestService({ ...config, copilot }, reportFailures);
    },
    close: async () => {
      await service?.close();
      await fake.close();
    },
  };
}

/*
 * Starts the service against the real wisp-proxy: the production catalogue,
 * the proxy attestation checked against the Runtime's signed pins and Phala's
 * collateral, and the Embed service credential held only in this config.
 * The service awaits its first attestation cycle before listening; any
 * outcome other than a verified one stops the demo with its failure class.
 */
async function checkCredential(env: DemoEnv): Promise<void> {
  const answer = await fetch(new URL("/v1/models", env.PROXY_URL), {
    headers: { "x-wisp-proxy-auth": `Bearer ${env.PROXY_SERVICE_CREDENTIAL}` },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => undefined);
  if (answer === undefined) {
    throw new Error(`wisp-proxy did not answer at ${env.PROXY_URL}`);
  }
  if (!answer.ok) {
    throw new Error(
      `wisp-proxy refused PROXY_SERVICE_CREDENTIAL (status ${answer.status}). Use the value of EMBED_SERVICE_CREDENTIAL in wisp-proxy.`,
    );
  }
}

export async function startRealService(
  env: DemoEnv,
  databaseURL: string,
  port: number,
): Promise<DemoService> {
  const operatorToken = randomBytes(32).toString("hex");
  const passkeys = passkeysOf(env);
  const config = parseConfig({
    PORT: String(port),
    DATABASE_URL: databaseURL,
    PROXY_URL: env.PROXY_URL,
    PROXY_SERVICE_CREDENTIAL: env.PROXY_SERVICE_CREDENTIAL,
    ROOT_KEY: randomBytes(32).toString("hex"),
    OPERATOR_TOKEN: operatorToken,
    MEMBER_JWT_ISSUER: env.MEMBER_JWT_ISSUER,
    MEMBER_JWKS_URL: env.MEMBER_JWKS_URL,
    MEMBER_JWT_AUDIENCE: env.MEMBER_JWT_AUDIENCE,
    CONSOLE_ORIGINS: env.CONSOLE_ORIGINS,
    PASSKEY_RP_ID: passkeys.rpID,
    PASSKEY_ORIGINS: passkeys.origins.join(","),
    OPERATOR_CLERK_ORGANIZATION_ID: env.OPERATOR_CLERK_ORG || undefined,
  });
  let service: RunningService | undefined = await startAttested(config);
  await checkCredential(env).catch(async (error: unknown) => {
    await service?.close();
    throw error;
  });
  return {
    url: service.url,
    operatorToken,
    withCopilot: async (copilot) => {
      const previous = service;
      service = undefined;
      await previous?.close();
      service = await startAttested({ ...config, copilot });
    },
    close: async () => {
      await service?.close();
    },
  };
}

async function startAttested(
  config: ReturnType<typeof parseConfig>,
): Promise<RunningService> {
  let attestation: LoggedRecord | undefined;
  const service = await startTestService(config, (record) => {
    if (record.route === attestationRoute) {
      attestation = record;
      process.stdout.write(
        `proxy attestation: ${(record as LoggedRecord).outcome} (status ${record.status})\n`,
      );
      return;
    }
    reportFailures(record);
  });
  if (attestation?.status !== 200) {
    await service.close();
    let outcome = "no outcome within 60 s";
    if (attestation?.outcome) {
      outcome = attestation.outcome;
    }
    throw new Error(
      `wisp-proxy's attestation did not verify (${outcome}): every Turn would fail modelUnavailable, so the demo stops.`,
    );
  }
  return service;
}
