import { Hono } from "hono";
import type pg from "pg";
import { registerAPIKeyRoutes } from "./apiKeyRoutes.js";
import { registerAssistantRoutes } from "./assistantRoutes.js";
import { createHttp } from "./http.js";
import type { Environment } from "./http.js";
import type { LogSink } from "./log.js";
import type { ModelSettings } from "./modelStream.js";
import { registerOperatorRoutes } from "./operatorRoutes.js";
import { registerTurnRoute } from "./turnRoute.js";

export interface AppDependencies {
  pool: pg.Pool;
  verifierKey: Buffer;
  operatorToken: string | undefined;
  model: string;
  allowUnauthenticatedTurns: boolean;
  proxy: Omit<ModelSettings, "model">;
}

export function createApp(dependencies: AppDependencies, log: LogSink): Hono<Environment> {
  const app = new Hono<Environment>();
  const http = createHttp(log);
  app.use(async (context, next) => {
    context.set("started", performance.now());
    await next();
  });
  registerOperatorRoutes(app, http, dependencies);
  registerAssistantRoutes(app, http, dependencies);
  registerAPIKeyRoutes(app, http, dependencies);
  if (dependencies.allowUnauthenticatedTurns) {
    registerTurnRoute(app, http, dependencies);
  }
  app.notFound((context) => http.fail(context, "unmatched", 404, "routeNotFound"));
  app.onError((_error, context) => http.fail(context, "unknown", 500, "internalError"));
  return app;
}
