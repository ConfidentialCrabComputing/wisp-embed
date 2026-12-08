import { readFileSync } from "node:fs";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import { provisionCopilot } from "./copilotProvisioning.js";

const usage = "pnpm --filter @wisp-embed/service copilot:setup --service <url> --console-origins <origin[,origin]> --api-key-file <file> [--assistant-id <id>] [--model <modelID>] [--verification off]";

function argument(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index < 0) {
    return undefined;
  }
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} needs a value. Usage: ${usage}`);
  }
  return value;
}

function required(flag: string): string {
  const value = argument(flag);
  if (value === undefined) {
    throw new Error(`${flag} is required. Usage: ${usage}`);
  }
  return value;
}

function verificationOf(serviceURL: string): "off" | undefined {
  if (argument("--verification") !== "off") {
    return undefined;
  }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(serviceURL).hostname)) {
    throw new Error("--verification off is only for a service on loopback");
  }
  return "off";
}

async function main(): Promise<void> {
  const serviceURL = required("--service");
  const apiKey = readFileSync(required("--api-key-file"), "utf8").trim();
  const server = createServerClient({ serviceURL, apiKey, verification: verificationOf(serviceURL) });
  try {
    const setup = await provisionCopilot(server, { consoleOrigins: required("--console-origins").split(",").map((origin) => origin.trim()), assistantID: argument("--assistant-id"), model: argument("--model") });
    let action = "Replaced";
    if (setup.created) {
      action = "Created";
    }
    process.stdout.write(`${action} the Console Copilot ${setup.assistantID}.\n\n`);
    process.stdout.write(`Service environment (restart the service):\n  COPILOT_ORGANIZATION_ID=${setup.organizationID}\n  COPILOT_ASSISTANT_ID=${setup.assistantID}\n\n`);
    process.stdout.write(`Console build environment (deploy the Console again):\n  VITE_COPILOT_ASSISTANT_ID=${setup.assistantID}\n`);
  } finally {
    server.close();
  }
}

main().catch((error: unknown) => {
  let message = String(error);
  if (error instanceof Error) {
    message = error.message;
  }
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
