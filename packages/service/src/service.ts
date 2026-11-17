import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import type { ServiceConfig } from "./config.js";
import { createPool } from "./database.js";
import { stderrSink } from "./log.js";
import type { LogSink } from "./log.js";
import { createProxyAuth } from "./proxyAuth.js";
import { createApp } from "./turnRoute.js";

export interface RunningService {
  url: string;
  close: () => Promise<void>;
}

export async function startService(config: ServiceConfig, log: LogSink = stderrSink): Promise<RunningService> {
  const pool = createPool(config.databaseURL);
  try {
    await pool.query("SELECT 1");
  } catch {
    await pool.end();
    throw new Error("The database is unreachable");
  }
  const auth = createProxyAuth({ issuer: config.oidcIssuer, clientID: config.oidcClientID, refreshToken: config.proxyRefreshToken });
  const app = createApp({ proxyURL: config.proxyURL, model: config.model, stallTimeoutMs: config.stallTimeoutMs, bearer: auth.bearer }, log);
  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
  } catch {
    await pool.end();
    throw new Error("The service could not listen on its host and port");
  }
  const address = server.address() as AddressInfo;
  return {
    url: `http://${config.host}:${address.port}`,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        if ("closeAllConnections" in server) {
          server.closeAllConnections();
        }
      });
      await pool.end();
    },
  };
}
