import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { requireOperator } from "./authentication.js";
import { nameSchema, parseUUID } from "./fieldSchemas.js";
import { enrollmentPublicKeyField } from "./signedRequests.js";
import type { Environment, Http } from "./http.js";
import type { OperatorLogSink } from "./log.js";
import { approveOrganization, createOrganization, deleteOrganizationRequest, listOrganizations, setMonthlyTokenLimit } from "./organizations.js";
import type { Organization } from "./organizations.js";
import type { Keyring } from "./rootKey.js";
import type { MemberAuthSettings } from "./memberTokens.js";

const organizationsRoute = "/v1/operator/organizations";
const monthlyTokenLimitRoute = "/v1/operator/organizations/:organizationID/monthly-token-limit";
const approvalRoute = "/v1/operator/organizations/:organizationID/approval";
const requestRoute = "/v1/operator/organizations/:organizationID/request";

const tokenLimitSchema = z.int().min(0);
const createSchema = z.strictObject({ name: nameSchema, monthlyTokenLimit: tokenLimitSchema, enrollmentPublicKey: enrollmentPublicKeyField });
const monthlyTokenLimitSchema = z.strictObject({ monthlyTokenLimit: tokenLimitSchema });

export function registerOperatorRoutes(
  app: Hono<Environment>,
  http: Http,
  dependencies: { pool: pg.Pool; keyring: Keyring; enrollmentBindingKey: Buffer; operatorToken: string | undefined; memberAuth: MemberAuthSettings | undefined; log: OperatorLogSink },
): void {
  const { pool, keyring } = dependencies;
  app.get(organizationsRoute, requireOperator(http, dependencies, "listOrganizations"), async (context) => {
    return http.reply(context, 200, { organizations: await listOrganizations(pool, keyring, dependencies.memberAuth) });
  });
  app.post(organizationsRoute, requireOperator(http, dependencies, "createOrganization"), http.limitBody(), async (context) => {
    const request = await http.readBody(context, createSchema);
    if (request instanceof Response) {
      return request;
    }
    const created = await createOrganization(pool, dependencies, request);
    if (created === "enrollmentKeyInUse") {
      return http.fail(context, 409, created);
    }
    return http.reply(context, 201, created);
  });
  app.put(monthlyTokenLimitRoute, requireOperator(http, dependencies, "setMonthlyTokenLimit"), http.limitBody(), async (context) => {
    const request = await http.readBody(context, monthlyTokenLimitSchema);
    if (request instanceof Response) {
      return request;
    }
    const organizationID = parseUUID(context.req.param("organizationID"));
    let organization: Organization | undefined;
    if (organizationID) {
      organization = await setMonthlyTokenLimit(pool, keyring, organizationID, request.monthlyTokenLimit);
    }
    if (!organization) {
      return http.fail(context, 404, "organizationNotFound");
    }
    return http.reply(context, 200, organization);
  });
  app.post(approvalRoute, requireOperator(http, dependencies, "approveOrganization"), http.limitBody(), async (context) => {
    const request = await http.readBody(context, monthlyTokenLimitSchema);
    if (request instanceof Response) {
      return request;
    }
    const organizationID = parseUUID(context.req.param("organizationID"));
    if (!organizationID) {
      return http.fail(context, 404, "organizationNotFound");
    }
    const approved = await approveOrganization(pool, keyring, organizationID, request.monthlyTokenLimit);
    if (approved === "organizationNotFound") {
      return http.fail(context, 404, approved);
    }
    if (approved === "organizationAlreadyApproved") {
      return http.fail(context, 409, approved);
    }
    return http.reply(context, 200, approved);
  });
  app.delete(requestRoute, requireOperator(http, dependencies, "rejectOrganization"), async (context) => {
    const organizationID = parseUUID(context.req.param("organizationID"));
    if (!organizationID) {
      return http.fail(context, 404, "organizationNotFound");
    }
    const deleted = await deleteOrganizationRequest(pool, organizationID);
    if (deleted === "organizationNotFound") {
      return http.fail(context, 404, deleted);
    }
    if (deleted === "organizationAlreadyApproved") {
      return http.fail(context, 409, deleted);
    }
    return http.noContent(context);
  });
}
