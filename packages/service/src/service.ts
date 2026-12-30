import { createLedgerConnections } from "./ledgerConnections.js";
import { createRealtimeDictations } from "./realtimeDictations.js";
import { createLedgerCorrections } from "./realtimeLedger.js";
import { createRealtimeMemory, machineMemory } from "./realtimeMemory.js";
import { createStartLimits, defaultStartRates } from "./realtimeStartLimits.js";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { verifierPurpose } from "./apiKeys.js";
import { createApp } from "./app.js";
import { reconcileWithdrawnModels } from "./assistants.js";
import { createCatalogue } from "./catalogue.js";
import { catalogueIntervalMs, catalogueRetryMs, startCatalogueRefresh } from "./catalogueRefresh.js";
import type { ServiceConfig } from "./config.js";
import { createPool, requestPoolOptions } from "./database.js";
import { createChannelRoutes } from "./channelRoutes.js";
import { stderrSink } from "./log.js";
import type { ServiceLogSink } from "./log.js";
import { createKnowledgeCache, knowledgeLoadPoolOptions } from "./knowledgeCache.js";
import { isolatedProcessor } from "./knowledgeChild.js";
import { indexerPoolOptions, startKnowledgeIndexer } from "./knowledgeIndexer.js";
import { createKnowledgeRetriever } from "./knowledgeRetrieval.js";
import { cacheKeyPurpose } from "./modelStream.js";
import { migrate } from "./migrate.js";
import { OnnxEmbedder } from "./onnxEmbedder.js";
import { startProxyAttestation } from "./proxyAttestation.js";
import type { ProxyAttestation } from "./proxyAttestation.js";
import { dstackQuoteSource } from "./quoteSource.js";
import type { QuoteSource } from "./quoteSource.js";
import type { DocumentReader } from "./documentChild.js";
import { machineReadingConcurrency } from "./documentQueue.js";
import { startRetentionSweeps, sweepPoolOptions } from "./retentionSweep.js";
import { createKeyring, deriveKey, resolveRootKey } from "./rootKey.js";
import { copilotEndUserPurpose } from "./copilotRoutes.js";
import { sessionTokenPurpose } from "./sessionTokens.js";
import { organizationBindingPurpose } from "./organizations.js";
import { enrollmentBindingPurpose } from "./enrollment.js";
import { createMemberAuthSettings } from "./memberTokens.js";

function startProxyAttestationUnlessOff(config: ServiceConfig, log: ServiceLogSink): ProxyAttestation {
  if (config.proxyAttestation === "off") {
    return { firstCycle: Promise.resolve(), assertProxyAttested: () => undefined, liveStreamTrusted: () => true, stop: () => undefined };
  }
  return startProxyAttestation(config.proxyURL, config.proxyAttestation, log);
}

const ledgerPoolSize = 4;

export interface RunningService {
  url: string;
  documentReaders: number;
  close: () => Promise<void>;
}

/*
 * Starts the service behind its encrypted channel: the application router is
 * private and only the handshake and tunnel routes listen, so the router logs
 * nothing and every log record is the channel's own, the retention sweep's,
 * the proxy attestation's or the realtime ledger corrections'.
 * Tests pass their own quote source; everywhere else dstack produces quotes.
 * The first check of wisp-proxy's attestation, then the first read of its
 * model list, are awaited, within their timeouts, before listening; the
 * service listens whatever their outcome, and model calls fail until the gate
 * opens and the catalogue holds a model.
 */
export async function startService(config: ServiceConfig, log: ServiceLogSink = stderrSink, options: { quoteSource?: QuoteSource; onInnerRequest?: (request: Request) => void; readDocument?: DocumentReader } = {}): Promise<RunningService> {
  const catalogue = createCatalogue(config.cataloguePolicy);
  const rootKey = await resolveRootKey(config.rootKey);
  const keyring = createKeyring(rootKey);
  const pool = createPool(config.databaseURL, requestPoolOptions);
  try {
    await pool.query("SELECT 1");
  } catch {
    await pool.end();
    throw new Error("The database is unreachable");
  }
  try {
    await migrate(config.databaseURL);
  } catch {
    await pool.end();
    throw new Error("The database could not be migrated");
  }
  const proxyAttestation = startProxyAttestationUnlessOff(config, log);
  await proxyAttestation.firstCycle;
  const indexerPool = createPool(config.databaseURL, indexerPoolOptions);
  const knowledgePool = createPool(config.databaseURL, knowledgeLoadPoolOptions);
  const embedder = new OnnxEmbedder(config.embeddingModelDirectory);
  const knowledgeIndexer = startKnowledgeIndexer(indexerPool, keyring, isolatedProcessor(config.embeddingModelDirectory), log);
  const knowledgeRetriever = createKnowledgeRetriever(createKnowledgeCache(knowledgePool, keyring, embedder.model, config.knowledgeCacheBytes), embedder, config.knowledgeMinScore);
  const proxy = { proxyURL: config.proxyURL, stallTimeoutMs: config.stallTimeoutMs, authorization: `Bearer ${config.proxyServiceCredential}`, cacheKeySecret: deriveKey(rootKey, cacheKeyPurpose), assertProxyAttested: proxyAttestation.assertProxyAttested };
  const catalogueRefresh = startCatalogueRefresh(catalogue, { proxy, policy: config.cataloguePolicy, intervalMs: catalogueIntervalMs, retryMs: catalogueRetryMs, onChange: () => reconcileWithdrawnModels(pool, keyring, catalogue) }, log);
  await catalogueRefresh.firstRead;
  const ledgerConnections = createLedgerConnections(config.databaseURL, ledgerPoolSize);
  const startLimits = createStartLimits(config.dictationStartRates ?? defaultStartRates);
  const realtime = createRealtimeDictations({
    proxy: { ...proxy, liveStreamTrusted: proxyAttestation.liveStreamTrusted },
    model: config.realtimeTranscription,
    ledger: ledgerConnections,
    corrections: createLedgerCorrections(ledgerConnections, log),
    memory: (onEvict) => createRealtimeMemory(machineMemory(), onEvict),
    takeStart: startLimits.take,
    takePublicStart: startLimits.takePublic,
    takePublicClip: startLimits.takePublicClip,
  });
  const documentReaders = machineReadingConcurrency();
  const innerApp = createApp({
    pool,
    verifierKey: deriveKey(rootKey, verifierPurpose),
    sessionTokenKey: deriveKey(rootKey, sessionTokenPurpose),
    keyring,
    enrollmentBindingKey: deriveKey(rootKey, enrollmentBindingPurpose),
    operatorToken: config.operatorToken,
    catalogue,
    turnMaxMs: config.turnMaxMs,
    knowledgeIndexer,
    knowledgeRetriever,
    transcription: config.transcription,
    log,
    memberAuth: config.memberAuth && createMemberAuthSettings(config.memberAuth, deriveKey(rootKey, organizationBindingPurpose)),
    passkeys: config.passkeys && { ...config.passkeys, bindingKey: deriveKey(rootKey, enrollmentBindingPurpose) },
    copilot: config.copilot && { ...config.copilot, endUserKey: deriveKey(rootKey, copilotEndUserPurpose) },
    proxy,
    realtime,
    organizationRequestAttempts: config.organizationRequestAttempts,
    browserTokenIssuance: config.browserTokenIssuance,
    readDocument: options.readDocument,
    readingConcurrency: documentReaders,
  });
  const routes = createChannelRoutes(innerApp, { quoteSource: options.quoteSource ?? dstackQuoteSource(config.dstackEndpoint), log, onInnerRequest: options.onInnerRequest, limits: config.channelLimits });
  const server = serve({ fetch: routes.fetch, hostname: config.host, port: config.port });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
  } catch {
    catalogueRefresh.stop();
    proxyAttestation.stop();
    await realtime.close();
    await ledgerConnections.close();
    await knowledgeIndexer.stop();
    await indexerPool.end();
    await knowledgePool.end();
    await pool.end();
    throw new Error("The service could not listen on its host and port");
  }
  const address = server.address() as AddressInfo;
  const sweepPool = createPool(config.databaseURL, sweepPoolOptions);
  const sweeps = startRetentionSweeps(sweepPool, keyring, config.retentionSweepMs, log);
  return {
    url: `http://${config.host}:${address.port}`,
    documentReaders,
    close: async () => {
      await realtime.close();
      catalogueRefresh.stop();
      proxyAttestation.stop();
      const sweepsStopped = sweeps.stop();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        if ("closeAllConnections" in server) {
          server.closeAllConnections();
        }
      });
      routes.close();
      await sweepsStopped;
      await knowledgeIndexer.stop();
      await indexerPool.end();
      await knowledgePool.end();
      await sweepPool.end();
      await ledgerConnections.close();
      await pool.end();
    },
  };
}
