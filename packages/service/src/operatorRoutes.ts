import type { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { requireOperator } from "./authentication.js";
import { nameSchema, parseUUID } from "./fieldSchemas.js";
import { enrollmentPublicKeyField } from "./signedRequests.js";
import type { Environment, Http } from "./http.js";
import type { OperatorLogSink } from "./log.js";
import { createOrganization, linkClerkOrganization, listOrganizations, setMonthlyTokenLimit } from "./organizations.js";
import type { ClerkLink, Organization } from "./organizations.js";
import type { Keyring } from "./rootKey.js";
import type { MemberAuthSettings } from "./memberTokens.js";

const organizationsRoute = "/v1/operator/organizations";
const monthlyTokenLimitRoute = "/v1/operator/organizations/:organizationID/monthly-token-limit";
const clerkOrganizationRoute = "/v1/operator/organizations/:organizationID/clerk-organization";

const tokenLimitSchema = z.int().min(0);
const clerkOrganizationIDSchema = z.string().regex(/^org_[A-Za-z0-9]+$/);
const createSchema = z.strictObject({ name: nameSchema, monthlyTokenLimit: tokenLimitSchema, enrollmentPublicKey: enrollmentPublicKeyField, clerkOrganizationID: clerkOrganizationIDSchema.optional() });
const monthlyTokenLimitSchema = z.strictObject({ monthlyTokenLimit: tokenLimitSchema });
const clerkOrganizationSchema = z.strictObject({ clerkOrganizationID: clerkOrganizationIDSchema });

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
    const { memberAuth } = dependencies;
    if (request.clerkOrganizationID !== undefined && !memberAuth) {
      return http.fail(context, 409, "memberAuthDisabled");
    }
    if (request.clerkOrganizationID !== undefined && request.clerkOrganizationID === memberAuth?.operatorOrganizationID) {
      return http.fail(context, 409, "operatorOrganization");
    }
    let clerk: ClerkLink | undefined;
    if (request.clerkOrganizationID !== undefined && memberAuth) {
      clerk = { clerkOrganizationID: request.clerkOrganizationID, issuer: memberAuth.issuer, bindingKey: memberAuth.bindingKey };
    }
    const created = await createOrganization(pool, dependencies, { name: request.name, monthlyTokenLimit: request.monthlyTokenLimit, enrollmentPublicKey: request.enrollmentPublicKey }, clerk);
    if (created === "clerkOrganizationAlreadyLinked") {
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
  app.put(clerkOrganizationRoute, requireOperator(http, dependencies, "linkClerkOrganization"), http.limitBody(), async (context) => {
    const request = await http.readBody(context, clerkOrganizationSchema);
    if (request instanceof Response) {
      return request;
    }
    const organizationID = parseUUID(context.req.param("organizationID"));
    const { memberAuth } = dependencies;
    if (!memberAuth) {
      return http.fail(context, 409, "memberAuthDisabled");
    }
    if (request.clerkOrganizationID === memberAuth.operatorOrganizationID) {
      return http.fail(context, 409, "operatorOrganization");
    }
    if (!organizationID) {
      return http.fail(context, 404, "organizationNotFound");
    }
    const outcome = await linkClerkOrganization(pool, organizationID, { clerkOrganizationID: request.clerkOrganizationID, issuer: memberAuth.issuer, bindingKey: memberAuth.bindingKey });
    if (outcome === "organizationNotFound") {
      return http.fail(context, 404, outcome);
    }
    if (outcome === "clerkOrganizationAlreadyLinked") {
      return http.fail(context, 409, outcome);
    }
    return http.noContent(context);
  });
}
