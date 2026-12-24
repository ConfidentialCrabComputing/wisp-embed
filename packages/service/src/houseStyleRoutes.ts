import { houseStylePath, houseStyleWriteSchema } from "@usewisp/embed-protocol/houseStyle";
import type { Hono } from "hono";
import type pg from "pg";
import { readAssistant } from "./assistants.js";
import { requireCredential } from "./authentication.js";
import { readHouseStyle, writeHouseStyle } from "./houseStyles.js";
import type { Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { Keyring } from "./rootKey.js";

const bodyBytes = 64 * 1024;

export function registerHouseStyleRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; memberAuth: MemberAuthSettings | undefined }): void {
  const { pool, keyring } = dependencies;
  const credential = requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "fullAccess", "apiKeyOrMember");
  app.get(houseStylePath, credential, async (context) => http.reply(context, 200, await readHouseStyle(pool, keyring, context.get("principal").organizationID)));
  app.put(houseStylePath, credential, http.limitBody(bodyBytes), async (context) => {
    const body = await http.readBody(context, houseStyleWriteSchema);
    if (body instanceof Response) {
      return body;
    }
    const { organizationID } = context.get("principal");
    const { modelAssistantID } = body.houseStyle;
    if (modelAssistantID !== null && (await readAssistant(pool, keyring, { organizationID, assistantIDs: null }, modelAssistantID))?.document.access !== "noBackend") {
      return http.invalid(context, [{ path: "houseStyle.modelAssistantID", message: "Choose an Assistant for visitors of this Organization" }]);
    }
    const written = await writeHouseStyle(pool, keyring, organizationID, body.houseStyle, body.ifUpdatedAt);
    if (!written) {
      return http.fail(context, 409, "houseStyleChanged");
    }
    return http.reply(context, 200, written);
  });
}
