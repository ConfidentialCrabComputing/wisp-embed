import type { Hono } from "hono";
import type pg from "pg";
import { requireCredential } from "./authentication.js";
import { publicModel } from "./catalogue.js";
import type { Catalogue } from "./catalogue.js";
import type { Environment, Http } from "./http.js";
import type { MemberAuthSettings } from "./memberTokens.js";

const modelsRoute = "/v1/models";

export function registerModelRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; catalogue: Catalogue; memberAuth: MemberAuthSettings | undefined }): void {
  const models = dependencies.catalogue.models.map(publicModel);
  app.get(modelsRoute, requireCredential(http, dependencies.pool, dependencies.verifierKey, dependencies.memberAuth, "anyKey", "apiKeyOrMember"), (context) => {
    return http.reply(context, 200, { models });
  });
}
