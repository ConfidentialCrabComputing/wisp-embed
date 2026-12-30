import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { Principal } from "./apiKeys.js";
import type { Admission } from "./browserAccess.js";
import type { Outcome } from "./log.js";
import type { ChannelBinding } from "./tunnel.js";

export type Environment = { Variables: { principal: Principal; admission: Admission }; Bindings: Partial<ChannelBinding> | undefined };

export type AppContext = Context<Environment>;

export interface Issue {
  path: string;
  message: string;
}

export interface Http {
  reply: (context: AppContext, status: ContentfulStatusCode, body: object) => Response;
  fail: (context: AppContext, status: ContentfulStatusCode, outcome: Outcome) => Response;
  noContent: (context: AppContext) => Response;
  limitBody: (maxSize?: number) => MiddlewareHandler<Environment>;
  invalid: (context: AppContext, issues: Issue[]) => Response;
  readBody: <T extends z.ZodType>(context: AppContext, schema: T) => Promise<z.output<T> | Response>;
}

export function createHttp(): Http {
  const reply: Http["reply"] = (context, status, body) => context.json(body, status);
  const fail: Http["fail"] = (context, status, outcome) => reply(context, status, { error: outcome });
  const invalid: Http["invalid"] = (context, issues) => reply(context, 400, { error: "invalidRequest", issues });
  return {
    reply,
    fail,
    invalid,
    noContent: (context) => context.body(null, 204),
    limitBody: (maxSize = 64 * 1024) => bodyLimit({ maxSize, onError: (context) => fail(context, 413, "payloadTooLarge") }),
    readBody: async (context, schema) => {
      const parsed = schema.safeParse(await context.req.json().catch(() => undefined));
      if (!parsed.success) {
        return invalid(
          context,
          parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
        );
      }
      return parsed.data;
    },
  };
}
