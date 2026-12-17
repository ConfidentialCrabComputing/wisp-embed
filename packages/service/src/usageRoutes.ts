import type { Hono } from "hono";
import type pg from "pg";
import { requireCredential, requireOperator } from "./authentication.js";
import type { Catalogue } from "./catalogue.js";
import type { Environment, Http } from "./http.js";
import type { ServiceLogSink } from "./log.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import type { Keyring } from "./rootKey.js";
import type { RunningTurns } from "./runningTurns.js";
import { currentUsage, endUserReportSchema, endUserUsageReport, monthlyReport, reportPeriodSchema, usageReport } from "./usageReports.js";

const usageRoute = "/v1/usage";
const usageReportRoute = "/v1/usage/report";
const endUserUsageRoute = "/v1/usage/end-users";
const endUserUsageBodyBytes = 512 * 1024;
const reportRoute = "/v1/operator/usage";
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

export function registerUsageRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; verifierKey: Buffer; catalogue: Catalogue; keyring: Keyring; operatorToken: string | undefined; memberAuth: MemberAuthSettings | undefined; log: ServiceLogSink; runningTurns: RunningTurns },
): void {
  const { pool } = dependencies;
  app.get(usageRoute, requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember"), async (context) => {
    const startedAt = performance.now();
    const usage = await currentUsage(pool, dependencies.keyring, dependencies.runningTurns, context.get("principal"));
    if (usage.unavailableAssistantBudgets.length > 0) {
      dependencies.log({ route: usageRoute, status: 200, durationMs: Math.round(performance.now() - startedAt), outcome: "storedDataIntegrity" });
    }
    return http.reply(context, 200, usage);
  });
  app.get(usageReportRoute, requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember"), async (context) => {
    const parsed = reportPeriodSchema.safeParse(context.req.query());
    if (!parsed.success) {
      return http.invalid(context, parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })));
    }
    return http.reply(context, 200, await usageReport(pool, dependencies.catalogue, context.get("principal"), parsed.data));
  });
  app.post(endUserUsageRoute, requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOnly"), http.limitBody(endUserUsageBodyBytes), async (context) => {
    const request = await http.readBody(context, endUserReportSchema);
    if (request instanceof Response) {
      return request;
    }
    return http.reply(context, 200, await endUserUsageReport(pool, dependencies.catalogue, dependencies.keyring, context.get("principal"), request));
  });
  app.get(reportRoute, requireOperator(http, dependencies, "readUsage"), async (context) => {
    const month = context.req.query("month");
    if (month !== undefined && !monthPattern.test(month)) {
      return http.invalid(context, [{ path: "month", message: "The month is written YYYY-MM" }]);
    }
    return http.reply(context, 200, await monthlyReport(pool, month));
  });
}
