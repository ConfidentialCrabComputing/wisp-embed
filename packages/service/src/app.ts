import { Hono } from "hono";
import type pg from "pg";
import { registerAPIKeyRoutes } from "./apiKeyRoutes.js";
import { registerAssistantRoutes } from "./assistantRoutes.js";
import { registerConversationRoutes } from "./conversationRoutes.js";
import { createHttp } from "./http.js";
import type { Environment } from "./http.js";
import type { LogSink } from "./log.js";
import { registerModelRoutes } from "./modelRoutes.js";
import { registerOperatorRoutes } from "./operatorRoutes.js";
import { registerSessionTokenRoutes } from "./sessionTokenRoutes.js";
import type { Catalogue } from "./catalogue.js";
import type { ProxySettings } from "./modelStream.js";
import { registerTurnRoute } from "./turnRoute.js";

export interface AppDependencies {
  pool: pg.Pool;
  verifierKey: Buffer;
  sessionTokenKey: Buffer;
  operatorToken: string | undefined;
  catalogue: Catalogue;
  proxy: ProxySettings;
  turnTimeoutMs: number;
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
  registerModelRoutes(app, http, dependencies);
  registerSessionTokenRoutes(app, http, dependencies);
  registerConversationRoutes(app, http, dependencies);
  registerTurnRoute(app, http, dependencies);
  app.notFound((context) => http.fail(context, "unmatched", 404, "routeNotFound"));
  app.onError((_error, context) => http.fail(context, "unknown", 500, "internalError"));
  return app;
}
