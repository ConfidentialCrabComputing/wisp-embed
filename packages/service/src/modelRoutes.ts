import type { Hono } from "hono";
import type pg from "pg";
import { requireKey } from "./authentication.js";
import { publicModel } from "./catalogue.js";
import type { Catalogue } from "./catalogue.js";
import type { Environment, Http } from "./http.js";

const modelsRoute = "/v1/models";

export function registerModelRoutes(app: Hono<Environment>, http: Http, dependencies: { pool: pg.Pool; verifierKey: Buffer; catalogue: Catalogue }): void {
  const models = dependencies.catalogue.models.map(publicModel);
  app.get(modelsRoute, requireKey(http, dependencies.pool, dependencies.verifierKey, modelsRoute, "anyKey"), (context) => {
    return http.reply(context, modelsRoute, 200, "completed", { models });
  });
}
