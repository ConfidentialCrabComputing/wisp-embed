import type { Hono } from "hono";
import type pg from "pg";
import { requireCredential, requireOperator } from "./authentication.js";
import type { Catalogue } from "./catalogue.js";
import type { Environment, Http } from "./http.js";
import type { OperatorLogSink } from "./log.js";
import type { MemberAuthSettings } from "./memberTokens.js";
import { currentUsage, monthlyReport, reportPeriodSchema, usageReport } from "./usageReports.js";

const usageRoute = "/v1/usage";
const usageReportRoute = "/v1/usage/report";
const reportRoute = "/v1/operator/usage";
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

export function registerUsageRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; verifierKey: Buffer; catalogue: Catalogue; operatorToken: string | undefined; memberAuth: MemberAuthSettings | undefined; log: OperatorLogSink },
): void {
  const { pool } = dependencies;
  app.get(usageRoute, requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember"), async (context) => {
    return http.reply(context, 200, await currentUsage(pool, context.get("principal")));
  });
  app.get(usageReportRoute, requireCredential(http, pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember"), async (context) => {
    const parsed = reportPeriodSchema.safeParse(context.req.query());
    if (!parsed.success) {
      return http.invalid(context, parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })));
    }
    return http.reply(context, 200, await usageReport(pool, dependencies.catalogue, context.get("principal"), parsed.data));
  });
  app.get(reportRoute, requireOperator(http, dependencies, "readUsage"), async (context) => {
    const month = context.req.query("month");
    if (month !== undefined && !monthPattern.test(month)) {
      return http.invalid(context, [{ path: "month", message: "The month is written YYYY-MM" }]);
    }
    return http.reply(context, 200, await monthlyReport(pool, month));
  });
}
