import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { createRemoteJWKSet } from "jose";
import { createServer } from "vite";
import { recreateDemoDatabase } from "./demoDatabase.js";
import { readDemoOptions } from "./demoEnv.js";
import type { DemoOptions } from "./demoEnv.js";
import { startRealService, startScriptedService } from "./demoServices.js";
import type { DemoService } from "./demoServices.js";
import { provision } from "./provision.js";
import { demoBackend } from "./demoBackend.js";
import { copilotTokenPath, startCopilotBackend } from "./copilotBackend.js";
import { provisionCopilot } from "./copilotProvision.js";

const servicePort = 8787;
const consolePort = 5173;
const sitePort = 5174;
const copilotPort = 8788;
const serviceURL = `http://127.0.0.1:${servicePort}`;
const siteOrigin = `http://localhost:${sitePort}`;
const consoleURL = `http://localhost:${consolePort}`;
const demoRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const cleanups: (() => unknown)[] = [];
let stopping = false;

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

async function stop(code: number): Promise<void> {
  if (stopping) {
    return;
  }
  stopping = true;
  say("Stopping the demo…");
  for (const cleanup of cleanups.reverse()) {
    await Promise.resolve(cleanup()).catch(() => undefined);
  }
  process.exit(code);
}

async function waitForConsole(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const reachable = await fetch(consoleURL)
      .then((response) => response.ok)
      .catch(() => false);
    if (reachable) {
      return;
    }
    await sleep(250);
  }
  throw new Error(`The Console did not answer on ${consoleURL}`);
}

async function startService(
  options: DemoOptions,
  databaseURL: string,
): Promise<DemoService> {
  const { env } = options;
  if (!options.realModel) {
    return startScriptedService(env, databaseURL, servicePort);
  }
  say("Checking wisp-proxy's attestation (up to 60 s)…");
  return startRealService(env, databaseURL, servicePort);
}

interface CopilotConsole {
  assistantID: string;
  tokenURL: string;
}

function copilotEnv(copilot: CopilotConsole | undefined): Record<string, string> {
  if (!copilot) {
    return {};
  }
  return {
    VITE_COPILOT_ASSISTANT_ID: copilot.assistantID,
    VITE_COPILOT_TOKEN_URL: copilot.tokenURL,
  };
}

async function startCopilot(
  options: DemoOptions,
  operatorToken: string,
): Promise<CopilotConsole | undefined> {
  if (!options.copilot) {
    return undefined;
  }
  const provisioned = await provisionCopilot({
    serviceURL,
    operatorToken,
    consoleOrigin: consoleURL,
    realModel: options.realModel,
  });
  cleanups.push(() => provisioned.server.close());
  const backend = await startCopilotBackend(
    {
      server: provisioned.server,
      assistantID: provisioned.assistantID,
      consoleOrigin: consoleURL,
      issuer: options.env.MEMBER_JWT_ISSUER,
      audience: options.env.MEMBER_JWT_AUDIENCE,
      keys: createRemoteJWKSet(new URL(options.env.MEMBER_JWKS_URL)),
      clerkOrganizationID: options.env.CLERK_LINKED_ORG,
      endUserKey: randomBytes(32),
    },
    copilotPort,
  );
  cleanups.push(() => backend.close());
  say(`Organization Wisp enrolled, Console Copilot ${provisioned.assistantID} ready.`);
  return {
    assistantID: provisioned.assistantID,
    tokenURL: `http://127.0.0.1:${copilotPort}${copilotTokenPath}`,
  };
}

function startConsole(
  publishableKey: string,
  operatorOrganizationID: string,
  copilot: CopilotConsole | undefined,
): void {
  const consoleProcess = spawn(
    "pnpm",
    [
      "--filter",
      "@wisp-embed/console",
      "dev",
      "--port",
      String(consolePort),
      "--strictPort",
    ],
    {
      cwd: repoRoot,
      detached: true,
      stdio: ["ignore", "ignore", "inherit"],
      env: {
        ...process.env,
        VITE_CLERK_PUBLISHABLE_KEY: publishableKey,
        VITE_SERVICE_URL: serviceURL,
        VITE_OPERATOR_CLERK_ORGANIZATION_ID: operatorOrganizationID,
        ...copilotEnv(copilot),
      },
    },
  );
  cleanups.push(() => {
    if (consoleProcess.pid !== undefined && consoleProcess.exitCode === null) {
      process.kill(-consoleProcess.pid, "SIGTERM");
    }
  });
  consoleProcess.once("exit", (code) => {
    if (!stopping) {
      process.stderr.write(`The Console stopped (exit ${code}).\n`);
      void stop(1);
    }
  });
}

async function start(): Promise<void> {
  const options = readDemoOptions(process.argv.slice(2));
  const databaseURL = await recreateDemoDatabase();
  say("Database wisp_embed_demo recreated.");

  const service = await startService(options, databaseURL);
  cleanups.push(() => service.close());
  say(`Service listening on ${service.url}, provisioning Tallyfox…`);

  const provisioned = await provision({
    serviceURL,
    operatorToken: service.operatorToken,
    clerkOrganizationID: options.env.CLERK_LINKED_ORG,
    memberUserID: options.env.DEMO_CLERK_MEMBER_USER_ID,
    siteOrigin,
    realModel: options.realModel,
  });
  cleanups.push(() => provisioned.server.close());
  say(
    `Organization ${provisioned.organizationID} enrolled, Assistant ${provisioned.assistantID} ready, Knowledge Base indexed.`,
  );

  const site = await createServer({
    root: demoRoot,
    configFile: false,
    logLevel: "warn",
    plugins: [
      react(),
      demoBackend(provisioned.server, { serviceURL, verification: "off", assistants: { tallyfox: provisioned.assistantID } }),
    ],
    server: { host: "localhost", port: sitePort, strictPort: true },
  });
  cleanups.push(() => site.close());
  await site.listen();

  const copilot = await startCopilot(options, service.operatorToken);
  startConsole(options.env.VITE_CLERK_PUBLISHABLE_KEY, options.env.OPERATOR_CLERK_ORG, copilot);
  await waitForConsole();

  let model = "scripted fake wisp-proxy";
  if (options.realModel) {
    model = "real wisp-proxy, attestation verified";
  }
  say("");
  say("Wisp Embed local demo is running");
  say(`  Demo site  ${siteOrigin}/tallyfox.html   Tallyfox with the Wisp assistant`);
  say(
    `  Console    ${consoleURL}   sign in as a Member of the linked Clerk Organization`,
  );
  if (!options.env.DEMO_CLERK_MEMBER_USER_ID) {
    say(
      "  DEMO_CLERK_MEMBER_USER_ID is not set: the Clerk Organization is not linked, so the Console refuses every Member until a Member is approved. Set it to your Clerk user ID and start the demo again.",
    );
  }
  say(
    `  Service    ${serviceURL}   fake TDX quote, ${model}, browser verification off`,
  );
  say("Press Ctrl-C to stop.");
}

process.once("SIGINT", () => void stop(0));
process.once("SIGTERM", () => void stop(0));

start().catch((error: unknown) => {
  let message = String(error);
  if (error instanceof Error) {
    message = error.message;
  }
  process.stderr.write(`\nThe demo could not start: ${message}\n\n`);
  void stop(1);
});
