import type { Hono } from "hono";
import type pg from "pg";
import { requireKey, requireOperator } from "./authentication.js";
import type { Environment, Http } from "./http.js";
import { currentUsage, monthlyReport } from "./usageReports.js";

const usageRoute = "/v1/usage";
const reportRoute = "/v1/operator/usage";
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;

export function registerUsageRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; operatorToken: string | undefined }): void {
  const { pool } = dependencies;
  app.get(usageRoute, requireKey(http, pool, dependencies.verifierKey, usageRoute, "anyKey"), async (context) => {
    return http.reply(context, usageRoute, 200, "completed", await currentUsage(pool, context.get("principal")));
  });
  app.get(reportRoute, requireOperator(http, dependencies.operatorToken, reportRoute), async (context) => {
    const month = context.req.query("month");
    if (month !== undefined && !monthPattern.test(month)) {
      return http.invalid(context, reportRoute, [{ path: "month", message: "The month is written YYYY-MM" }]);
    }
    return http.reply(context, reportRoute, 200, "completed", await monthlyReport(pool, month));
  });
}
