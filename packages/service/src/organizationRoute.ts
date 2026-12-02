import type { Hono } from "hono";
import type pg from "pg";
import { requireCredential } from "./authentication.js";
import type { Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { readOrganization } from "./organizations.js";
import type { Keyring } from "./rootKey.js";

const organizationRoute = "/v1/organization";

export function registerOrganizationRoute(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; memberAuth: MemberAuthSettings | undefined },
): void {
  const { pool } = dependencies;
  app.get(organizationRoute, requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember"), async (context) => {
    return http.reply(context, 200, await readOrganization(pool, dependencies.keyring, context.get("principal").organizationID));
  });
}
