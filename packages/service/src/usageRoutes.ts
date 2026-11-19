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
  app.get(usageRoute, requireKey(http, pool, dependencies.verifierKey, "anyKey"), async (context) => {
    return http.reply(context, 200, await currentUsage(pool, context.get("principal")));
  });
  app.get(reportRoute, requireOperator(http, dependencies.operatorToken), async (context) => {
    const month = context.req.query("month");
    if (month !== undefined && !monthPattern.test(month)) {
      return http.invalid(context, [{ path: "month", message: "The month is written YYYY-MM" }]);
    }
    return http.reply(context, 200, await monthlyReport(pool, month));
  });
}
