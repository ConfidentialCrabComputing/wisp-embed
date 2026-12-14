import type { Hono } from "hono";
import type pg from "pg";
import { requireCredential } from "./authentication.js";
import type { Catalogue } from "./catalogue.js";
import type { Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { Keyring } from "./rootKey.js";
import { readUsageGroupPolicy, readUsageGroups, usageGroupLimitSchema, usageGroupPolicySchema, usageGroupReadSchema, writeUsageGroupLimit, writeUsageGroupPolicy } from "./usageGroupLimits.js";
import { endUserUsageReport, usageGroupReportSchema } from "./usageReports.js";

const policyRoute = "/v1/usage-groups/policy";
const readRoute = "/v1/usage-groups/read";
const limitRoute = "/v1/usage-groups/limit";
const reportRoute = "/v1/usage-groups/report";
const usageGroupIDsBodyBytes = 512 * 1024;

export function registerUsageGroupRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; verifierKey: Buffer; catalogue: Catalogue; keyring: Keyring; memberAuth: MemberAuthSettings | undefined },
): void {
  const { pool, keyring } = dependencies;
  const anyKey = requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember");
  const fullAccess = requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "fullAccess", "apiKeyOrMember");
  app.get(policyRoute, anyKey, async (context) => {
    return http.reply(context, 200, await readUsageGroupPolicy(pool, context.get("principal").organizationID));
  });
  app.put(policyRoute, fullAccess, http.limitBody(), async (context) => {
    const request = await http.readBody(context, usageGroupPolicySchema);
    if (request instanceof Response) {
      return request;
    }
    return http.reply(context, 200, await writeUsageGroupPolicy(pool, context.get("principal").organizationID, request));
  });
  app.post(readRoute, fullAccess, http.limitBody(usageGroupIDsBodyBytes), async (context) => {
    const request = await http.readBody(context, usageGroupReadSchema);
    if (request instanceof Response) {
      return request;
    }
    return http.reply(context, 200, await readUsageGroups(pool, keyring, context.get("principal").organizationID, request.usageGroupIDs));
  });
  app.put(limitRoute, fullAccess, http.limitBody(), async (context) => {
    const request = await http.readBody(context, usageGroupLimitSchema);
    if (request instanceof Response) {
      return request;
    }
    return http.reply(context, 200, await writeUsageGroupLimit(pool, keyring, context.get("principal").organizationID, request));
  });
  app.post(reportRoute, anyKey, http.limitBody(usageGroupIDsBodyBytes), async (context) => {
    const request = await http.readBody(context, usageGroupReportSchema);
    if (request instanceof Response) {
      return request;
    }
    return http.reply(context, 200, await endUserUsageReport(pool, dependencies.catalogue, keyring, context.get("principal"), { ...request, endUserIDs: [] }));
  });
}
