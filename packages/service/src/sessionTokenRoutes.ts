import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { variableNamePattern } from "./assistantDocument.js";
import { readAssistant } from "./assistants.js";
import type { StoredAssistant } from "./assistants.js";
import { requireCredential } from "./authentication.js";
import { endUserIDSchema, parseUUID, usageGroupIDSchema } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { Keyring } from "./rootKey.js";
import { sealSessionToken } from "./sessionTokens.js";
import { readUsageGroupPolicy } from "./usageGroupLimits.js";

const mintRoute = "/v1/assistants/:assistantID/session-tokens";
const maxPromptVariablesBytes = 8 * 1024;

function isVariableMap(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value).every(([name, variable]) => variableNamePattern.test(name) && typeof variable === "string");
}

const mintSchema = z.strictObject({
  endUserID: endUserIDSchema,
  usageGroupID: usageGroupIDSchema.optional(),
  promptVariables: z
    .custom<Record<string, string>>(isVariableMap, { message: "Prompt Variables map camelCase names to strings" })
    .default({})
    .refine((variables) => Buffer.byteLength(JSON.stringify(variables), "utf8") <= maxPromptVariablesBytes, { message: `The Prompt Variables are larger than ${maxPromptVariablesBytes} bytes` }),
});

export function registerSessionTokenRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; verifierKey: Buffer; sessionTokenKey: Buffer; keyring: Keyring; memberAuth: MemberAuthSettings | undefined },
): void {
  const { pool, verifierKey, sessionTokenKey, keyring } = dependencies;
  app.post(mintRoute, requireCredential(http, pool, verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOnly"), http.limitBody(), async (context) => {
    const request = await http.readBody(context, mintSchema);
    if (request instanceof Response) {
      return request;
    }
    const principal = context.get("principal");
    const assistantID = parseUUID(context.req.param("assistantID"));
    let assistant: StoredAssistant | undefined;
    if (assistantID) {
      assistant = await readAssistant(pool, keyring, principal, assistantID);
    }
    if (!assistant) {
      return http.fail(context, 404, "assistantNotFound");
    }
    if (assistant.document.access === "noBackend") {
      return http.fail(context, 409, "noBackendAssistant");
    }
    const declared = new Set(assistant.document.prompt.variables);
    if (Object.keys(request.promptVariables).some((name) => !declared.has(name))) {
      return http.invalid(context, [{ path: "promptVariables", message: "A variable is not declared by the Assistant's template" }]);
    }
    if (request.usageGroupID === undefined && (await readUsageGroupPolicy(pool, principal.organizationID)).required) {
      return http.invalid(context, [{ path: "usageGroupID", message: "This Organization requires a usage group on each Session Token" }]);
    }
    const subject: Parameters<typeof sealSessionToken>[1] = { organizationID: principal.organizationID, assistantID: assistant.assistantID, endUserID: request.endUserID, usageGroupID: request.usageGroupID, promptVariables: request.promptVariables };
    if (assistant.document.access === "browserKey") {
      subject.keyBound = true;
    }
    const minted = sealSessionToken(sessionTokenKey, subject, Math.floor(Date.now() / 1000));
    return http.reply(context, 201, { token: minted.token, expiresAt: minted.expiresAt.toISOString(), expiresIn: minted.expiresIn });
  });
}
