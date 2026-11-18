import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { requireOperator } from "./authentication.js";
import { nameSchema, parseUUID } from "./fieldSchemas.js";
import type { Environment, Http } from "./http.js";
import { createOrganization, setMonthlyTokenLimit } from "./organizations.js";
import type { Organization } from "./organizations.js";
import type { Keyring } from "./rootKey.js";

const organizationsRoute = "/v1/operator/organizations";
const monthlyTokenLimitRoute = "/v1/operator/organizations/:organizationID/monthly-token-limit";

const tokenLimitSchema = z.int().min(0);
const createSchema = z.strictObject({ name: nameSchema, monthlyTokenLimit: tokenLimitSchema });
const monthlyTokenLimitSchema = z.strictObject({ monthlyTokenLimit: tokenLimitSchema });

export function registerOperatorRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; keyring: Keyring; operatorToken: string | undefined }): void {
  const { pool, keyring, operatorToken } = dependencies;
  app.post(organizationsRoute, requireOperator(http, operatorToken, organizationsRoute), http.limitBody(organizationsRoute), async (context) => {
    const request = await http.readBody(context, organizationsRoute, createSchema);
    if (request instanceof Response) {
      return request;
    }
    const { organization, bootstrapKey } = await createOrganization(pool, dependencies, request);
    return http.reply(context, organizationsRoute, 201, "completed", { ...organization, bootstrapKey });
  });
  app.put(monthlyTokenLimitRoute, requireOperator(http, operatorToken, monthlyTokenLimitRoute), http.limitBody(monthlyTokenLimitRoute), async (context) => {
    const request = await http.readBody(context, monthlyTokenLimitRoute, monthlyTokenLimitSchema);
    if (request instanceof Response) {
      return request;
    }
    const organizationID = parseUUID(context.req.param("organizationID"));
    let organization: Organization | undefined;
    if (organizationID) {
      organization = await setMonthlyTokenLimit(pool, keyring, organizationID, request.monthlyTokenLimit);
    }
    if (!organization) {
      return http.fail(context, monthlyTokenLimitRoute, 404, "organizationNotFound");
    }
    return http.reply(context, monthlyTokenLimitRoute, 200, "completed", organization);
  });
}
