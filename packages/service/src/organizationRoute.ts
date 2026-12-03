import type { Hono } from "hono";
import type pg from "pg";
import { listApprovedMembers } from "./approvedMembers.js";
import { requireCredential } from "./authentication.js";
import type { Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { readOrganization } from "./organizations.js";
import type { PasskeySettings } from "./passkeyStore.js";
import type { Keyring } from "./rootKey.js";

const organizationRoute = "/v1/organization";
const approvedMembersRoute = "/v1/approved-members";

export function registerOrganizationRoute(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; memberAuth: MemberAuthSettings | undefined; passkeys: PasskeySettings | undefined },
): void {
  const { pool } = dependencies;
  const credential = requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember");
  app.get(organizationRoute, credential, async (context) => {
    return http.reply(context, 200, await readOrganization(pool, dependencies.keyring, context.get("principal").organizationID, dependencies.passkeys !== undefined));
  });
  app.get(approvedMembersRoute, credential, async (context) => {
    const memberUserIDs = await listApprovedMembers(pool, dependencies.keyring, context.get("principal").organizationID);
    return http.reply(context, 200, { memberUserIDs });
  });
}
