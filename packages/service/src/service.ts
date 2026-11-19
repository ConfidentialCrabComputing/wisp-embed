import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { verifierPurpose } from "./apiKeys.js";
import { createApp } from "./app.js";
import { reconcileWithdrawnModels } from "./assistants.js";
import { loadCatalogue } from "./catalogue.js";
import type { ServiceConfig } from "./config.js";
import { createPool, requestPoolOptions } from "./database.js";
import { stderrSink } from "./log.js";
import type { LogSink } from "./log.js";
import { migrate } from "./migrate.js";
import { createProxyAuth } from "./proxyAuth.js";
import { startRetentionSweeps, sweepPoolOptions } from "./retentionSweep.js";
import { createKeyring, deriveKey } from "./rootKey.js";
import { sessionTokenPurpose } from "./sessionTokens.js";

export interface RunningService {
  url: string;
  close: () => Promise<void>;
}

export async function startService(config: ServiceConfig, log: LogSink = stderrSink): Promise<RunningService> {
  const catalogue = loadCatalogue(config.modelCataloguePath);
  const keyring = createKeyring(config.rootKey);
  const pool = createPool(config.databaseURL, requestPoolOptions);
  try {
    await pool.query("SELECT 1");
  } catch {
    await pool.end();
    throw new Error("The database is unreachable");
  }
  try {
    await migrate(config.databaseURL);
    await reconcileWithdrawnModels(pool, keyring, catalogue);
  } catch {
    await pool.end();
    throw new Error("The database could not be migrated and reconciled with the model catalogue");
  }
  const auth = createProxyAuth({ issuer: config.oidcIssuer, clientID: config.oidcClientID, refreshToken: config.proxyRefreshToken });
  const app = createApp(
    {
      pool,
      verifierKey: deriveKey(config.rootKey, verifierPurpose),
      sessionTokenKey: deriveKey(config.rootKey, sessionTokenPurpose),
      keyring,
      operatorToken: config.operatorToken,
      catalogue,
      turnTimeoutMs: config.turnTimeoutMs,
      proxy: { proxyURL: config.proxyURL, stallTimeoutMs: config.stallTimeoutMs, bearer: auth.bearer },
    },
    log,
  );
  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port, serverOptions: { maxHeaderSize: 32 * 1024 } });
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
  const sweepPool = createPool(config.databaseURL, sweepPoolOptions);
  const sweeps = startRetentionSweeps(sweepPool, keyring, config.retentionSweepMs, log);
  return {
    url: `http://${config.host}:${address.port}`,
    close: async () => {
      const sweepsStopped = sweeps.stop();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        if ("closeAllConnections" in server) {
          server.closeAllConnections();
        }
      });
      await sweepsStopped;
      await sweepPool.end();
      await pool.end();
    },
  };
}
