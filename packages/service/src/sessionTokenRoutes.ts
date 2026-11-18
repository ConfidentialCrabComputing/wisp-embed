import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { variableNamePattern } from "./assistantDocument.js";
import { readAssistant } from "./assistants.js";
import type { StoredAssistant } from "./assistants.js";
import { requireKey } from "./authentication.js";
import { parseUUID } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import type { Keyring } from "./rootKey.js";
import { sealSessionToken } from "./sessionTokens.js";

const mintRoute = "/v1/assistants/:assistantID/session-tokens";
const maxEndUserIDCharacters = 256;
const maxPromptVariablesBytes = 8 * 1024;

function isVariableMap(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.entries(value).every(([name, variable]) => variableNamePattern.test(name) && typeof variable === "string");
}

const mintSchema = z.strictObject({
  endUserID: z
    .string()
    .min(1)
    .refine((endUserID) => [...endUserID].length <= maxEndUserIDCharacters, { message: `The End User id is longer than ${maxEndUserIDCharacters} characters` })
    .refine((endUserID) => !/\p{Cs}/u.test(endUserID), { message: "The End User id is not well-formed Unicode" }),
  promptVariables: z
    .custom<Record<string, string>>(isVariableMap, { message: "Prompt Variables map camelCase names to strings" })
    .default({})
    .refine((variables) => Buffer.byteLength(JSON.stringify(variables), "utf8") <= maxPromptVariablesBytes, { message: `The Prompt Variables are larger than ${maxPromptVariablesBytes} bytes` }),
});

export function registerSessionTokenRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; sessionTokenKey: Buffer; keyring: Keyring }): void {
  const { pool, verifierKey, sessionTokenKey, keyring } = dependencies;
  app.post(mintRoute, requireKey(http, pool, verifierKey, mintRoute, "anyKey"), http.limitBody(mintRoute), async (context) => {
    const request = await http.readBody(context, mintRoute, mintSchema);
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
      return http.fail(context, mintRoute, 404, "assistantNotFound");
    }
    const declared = new Set(assistant.document.prompt.variables);
    if (Object.keys(request.promptVariables).some((name) => !declared.has(name))) {
      return http.invalid(context, mintRoute, [{ path: "promptVariables", message: "A variable is not declared by the Assistant's template" }]);
    }
    const minted = sealSessionToken(
      sessionTokenKey,
      { organizationID: principal.organizationID, assistantID: assistant.assistantID, endUserID: request.endUserID, promptVariables: request.promptVariables },
      Math.floor(Date.now() / 1000),
    );
    return http.reply(context, mintRoute, 201, "completed", { token: minted.token, expiresAt: minted.expiresAt.toISOString(), expiresIn: minted.expiresIn });
  });
}
