import { readFileSync } from "node:fs";
import { parseArgs, parseEnv } from "node:util";

const scriptedNames = [
  "MEMBER_JWT_ISSUER",
  "MEMBER_JWKS_URL",
  "MEMBER_JWT_AUDIENCE",
  "CONSOLE_ORIGINS",
  "VITE_CLERK_PUBLISHABLE_KEY",
  "CLERK_LINKED_ORG",
] as const;

const realModelNames = ["PROXY_URL", "PROXY_SERVICE_CREDENTIAL"] as const;

type EnvName =
  | (typeof scriptedNames)[number]
  | (typeof realModelNames)[number];

export type DemoEnv = Record<EnvName, string> & { OPERATOR_CLERK_ORG: string; DEMO_CLERK_MEMBER_USER_ID: string; COPILOT_CLERK_ORG: string };

export interface DemoOptions {
  env: DemoEnv;
  realModel: boolean;
  copilot: boolean;
}

export function readDemoOptions(args: string[]): DemoOptions {
  const { values } = parseArgs({
    args,
    options: {
      "env-file": { type: "string" },
      "real-model": { type: "boolean" },
      copilot: { type: "boolean" },
    },
    allowPositionals: true,
  });
  const path = values["env-file"] ?? process.env.DEMO_ENV_FILE;
  if (!path) {
    throw new Error(
      "Pass --env-file <path> or set DEMO_ENV_FILE (see packages/demo/README.md)",
    );
  }
  const realModel = values["real-model"] === true;
  const required: EnvName[] = [...scriptedNames];
  if (realModel) {
    required.push(...realModelNames);
  }
  const parsed = parseEnv(readFileSync(path, "utf8"));
  const missing = required.filter((name) => !parsed[name]);
  if (missing.length > 0) {
    throw new Error(`${path} lacks ${missing.join(", ")}`);
  }
  if (parsed.COPILOT_CLERK_ORG && parsed.COPILOT_CLERK_ORG === parsed.CLERK_LINKED_ORG) {
    throw new Error(`${path}: COPILOT_CLERK_ORG must differ from CLERK_LINKED_ORG`);
  }
  const env: Partial<DemoEnv> = {};
  for (const name of required) {
    env[name] = String(parsed[name]);
  }
  return {
    env: {
      PROXY_URL: "",
      PROXY_SERVICE_CREDENTIAL: "",
      OPERATOR_CLERK_ORG: String(parsed.OPERATOR_CLERK_ORG ?? ""),
      DEMO_CLERK_MEMBER_USER_ID: String(parsed.DEMO_CLERK_MEMBER_USER_ID ?? ""),
      COPILOT_CLERK_ORG: String(parsed.COPILOT_CLERK_ORG ?? ""),
      ...env,
    } as DemoEnv,
    realModel,
    copilot: values.copilot === true,
  };
}
