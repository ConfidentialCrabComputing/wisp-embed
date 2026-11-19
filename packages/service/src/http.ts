import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { Principal } from "./apiKeys.js";
import type { Admission } from "./browserAccess.js";
import type { LogSink, Outcome } from "./log.js";

export type Environment = { Variables: { started: number; principal: Principal; admission: Admission } };

export type AppContext = Context<Environment>;

export interface Issue {
  path: string;
  message: string;
}

export interface Http {
  record: (context: AppContext, route: string, status: number, outcome: Outcome) => void;
  reply: (context: AppContext, route: string, status: ContentfulStatusCode, outcome: Outcome, body: object) => Response;
  fail: (context: AppContext, route: string, status: ContentfulStatusCode, outcome: Outcome) => Response;
  noContent: (context: AppContext, route: string) => Response;
  limitBody: (route: string, maxSize?: number) => MiddlewareHandler<Environment>;
  invalid: (context: AppContext, route: string, issues: Issue[]) => Response;
  readBody: <T extends z.ZodType>(context: AppContext, route: string, schema: T) => Promise<z.output<T> | Response>;
}

export function createHttp(log: LogSink): Http {
  const record: Http["record"] = (context, route, status, outcome) => {
    const started = context.get("started") ?? performance.now();
    log({ route, status, durationMs: Math.round(performance.now() - started), outcome });
  };
  const reply: Http["reply"] = (context, route, status, outcome, body) => {
    record(context, route, status, outcome);
    return context.json(body, status);
  };
  const fail: Http["fail"] = (context, route, status, outcome) => reply(context, route, status, outcome, { error: outcome });
  const invalid: Http["invalid"] = (context, route, issues) => reply(context, route, 400, "invalidRequest", { error: "invalidRequest", issues });
  return {
    record,
    reply,
    fail,
    invalid,
    noContent: (context, route) => {
      record(context, route, 204, "completed");
      return context.body(null, 204);
    },
    limitBody: (route, maxSize = 64 * 1024) => bodyLimit({ maxSize, onError: (context) => fail(context, route, 413, "payloadTooLarge") }),
    readBody: async (context, route, schema) => {
      const parsed = schema.safeParse(await context.req.json().catch(() => undefined));
      if (!parsed.success) {
        return invalid(
          context,
          route,
          parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
        );
      }
      return parsed.data;
    },
  };
}
