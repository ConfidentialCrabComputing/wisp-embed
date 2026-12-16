import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import { channelIDBytes, coalesceMs, handshakePath, keepaliveMs, lifetimeMs, tunnelPathPrefix } from "@usewisp/embed-protocol/channelConstants";
import type { ChannelErrorCode } from "@usewisp/embed-protocol/channelConstants";
import { Hono } from "hono";
import type { Context } from "hono";
import { answer, preflight, refused } from "./channelResponses.js";
import type { Refusal } from "./channelResponses.js";
import { createChannelTable } from "./channels.js";
import type { PumpTiming } from "./framePump.js";
import { createHandshake } from "./handshake.js";
import { createHandshakeGate } from "./handshakeGate.js";
import type { ChannelLogRecord, ChannelLogSink, ChannelRoute } from "./log.js";
import type { QuoteSource } from "./quoteSource.js";
import { createTunnel } from "./tunnel.js";
import type { InnerApp } from "./tunnel.js";

export interface ChannelLimits {
  maxChannels: number;
  maxOpenResponses: number;
  maxPendingUploads: number;
  maxSmallPendingUploads: number;
  handshakesPerSecond: number;
  handshakeBurst: number;
  maxPendingQuotes: number;
}

export const defaultChannelLimits: ChannelLimits = {
  maxChannels: 10_000,
  maxOpenResponses: 4_000,
  maxPendingUploads: 64,
  maxSmallPendingUploads: 512,
  handshakesPerSecond: 10,
  handshakeBurst: 30,
  maxPendingQuotes: 16,
};

export const defaultPumpTiming: PumpTiming = { coalesceMs, keepaliveMs };

const uploadIdleMs = 30_000;

export interface ChannelDependencies {
  quoteSource: QuoteSource;
  log: ChannelLogSink;
  onInnerRequest?: (request: Request) => void;
  limits?: Partial<ChannelLimits>;
  timing?: Partial<PumpTiming>;
  now?: () => number;
}

type ChannelEnvironment = { Variables: { started: number } };

type ChannelContext = Context<ChannelEnvironment>;

const tunnelPath = `${tunnelPathPrefix}:channelID`;

export interface ChannelRoutes {
  fetch: Hono<ChannelEnvironment>["fetch"];
  close: () => void;
}

export function createChannelRoutes(innerApp: InnerApp, dependencies: ChannelDependencies): ChannelRoutes {
  const limits = { ...defaultChannelLimits, ...dependencies.limits };
  const now = dependencies.now ?? (() => performance.now());
  const table = createChannelTable({ maxChannels: limits.maxChannels, lifetimeMs, now });
  const gate = createHandshakeGate({ perSecond: limits.handshakesPerSecond, burst: limits.handshakeBurst, maxPendingQuotes: limits.maxPendingQuotes, now });
  const handshake = createHandshake({ table, quoteSource: dependencies.quoteSource, gate });
  const tunnel = createTunnel({ table, innerApp, onInnerRequest: dependencies.onInnerRequest, maxOpenResponses: limits.maxOpenResponses, maxPendingUploads: limits.maxPendingUploads, maxSmallPendingUploads: limits.maxSmallPendingUploads, uploadIdleMs, timing: { ...defaultPumpTiming, ...dependencies.timing } });
  const record = (context: ChannelContext, route: ChannelRoute, status: number, channelError?: ChannelErrorCode) => {
    const entry: ChannelLogRecord = { route, status, durationMs: Math.round(performance.now() - context.get("started")) };
    if (channelError !== undefined) {
      entry.channelError = channelError;
    }
    dependencies.log(entry);
  };
  const refuse = (context: ChannelContext, route: ChannelRoute, refusal: Refusal): Response => {
    const response = refused(refusal);
    record(context, route, response.status, refusal.code);
    return response;
  };
  const app = new Hono<ChannelEnvironment>();
  app.use(async (context, next) => {
    context.set("started", performance.now());
    await next();
  });
  app.options(handshakePath, (context) => {
    record(context, "handshake", 204);
    return preflight();
  });
  app.options(tunnelPath, (context) => {
    if (fromB64u(context.req.param("channelID"))?.length !== channelIDBytes) {
      return answer(null, 404);
    }
    record(context, "tunnel", 204);
    return preflight();
  });
  app.post(handshakePath, async (context) => {
    const result = await handshake(context.req.raw);
    if (result instanceof Response) {
      record(context, "handshake", result.status);
      return result;
    }
    return refuse(context, "handshake", result);
  });
  app.post(tunnelPath, async (context) => {
    const result = await tunnel(context.req.raw, context.req.param("channelID"), () => record(context, "tunnel", 200));
    if (result instanceof Response) {
      return result;
    }
    return refuse(context, "tunnel", result);
  });
  app.notFound(() => answer(null, 404));
  app.onError((_error, context) => {
    let route: ChannelRoute = "tunnel";
    if (context.req.path === handshakePath) {
      route = "handshake";
    }
    record(context, route, 500);
    return answer(null, 500);
  });
  return { fetch: app.fetch, close: table.close };
}
