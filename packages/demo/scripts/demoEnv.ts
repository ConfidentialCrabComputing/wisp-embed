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

const realModelNames = ["OIDC_ISSUER", "OIDC_CLIENT_ID", "PROXY_URL"] as const;

const storedTokenName = "PROXY_REFRESH_TOKEN";

type EnvName =
  | (typeof scriptedNames)[number]
  | (typeof realModelNames)[number]
  | typeof storedTokenName;

export type DemoEnv = Record<EnvName, string>;

export interface DemoOptions {
  env: DemoEnv;
  realModel: boolean;
  refreshTokenFromEnv: boolean;
}

export function readDemoOptions(args: string[]): DemoOptions {
  const { values } = parseArgs({
    args,
    options: {
      "env-file": { type: "string" },
      "real-model": { type: "boolean" },
      "proxy-refresh-token-from-env": { type: "boolean" },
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
  const refreshTokenFromEnv = values["proxy-refresh-token-from-env"] === true;
  if (refreshTokenFromEnv && !realModel) {
    throw new Error("--proxy-refresh-token-from-env needs --real-model");
  }
  const required: EnvName[] = [...scriptedNames];
  if (realModel) {
    required.push(...realModelNames);
  }
  if (refreshTokenFromEnv) {
    required.push(storedTokenName);
  }
  const parsed = parseEnv(readFileSync(path, "utf8"));
  const missing = required.filter((name) => !parsed[name]);
  if (missing.length > 0) {
    throw new Error(`${path} lacks ${missing.join(", ")}`);
  }
  const env: Partial<DemoEnv> = {};
  for (const name of required) {
    env[name] = String(parsed[name]);
  }
  return {
    env: {
      OIDC_ISSUER: "",
      OIDC_CLIENT_ID: "",
      PROXY_URL: "",
      PROXY_REFRESH_TOKEN: "",
      ...env,
    } as DemoEnv,
    realModel,
    refreshTokenFromEnv,
  };
}
