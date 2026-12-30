import { catalogueModelsFrom } from "./catalogue.js";
import type { CataloguePolicy, LiveCatalogue } from "./catalogue.js";
import type { LogSink, Outcome } from "./log.js";
import { proxyFetch } from "./proxyFetch.js";
import type { ProxyEndpoint } from "./proxyFetch.js";
import { TurnFailure } from "./turnFailure.js";

export const catalogueRoute = "proxy models";

export const catalogueIntervalMs = 15 * 60_000;

export const catalogueRetryMs = 30_000;

const readTimeoutMs = 30_000;

export interface CatalogueRefreshSettings {
  proxy: ProxyEndpoint & { authorization: string };
  policy: CataloguePolicy;
  intervalMs: number;
  retryMs: number;
  onChange: () => Promise<void>;
}

export interface CatalogueRefresh {
  firstRead: Promise<void>;
  stop: () => void;
}

class CatalogueReadFailure extends Error {
  constructor(readonly outcome: Outcome) {
    super(outcome);
  }
}

async function readModels(settings: CatalogueRefreshSettings, signal: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await proxyFetch(settings.proxy, "/v1/models", { headers: { "x-wisp-proxy-auth": settings.proxy.authorization }, redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(readTimeoutMs)]) });
  } catch (error) {
    if (error instanceof TurnFailure) {
      throw new CatalogueReadFailure("proxyUnattested");
    }
    throw new CatalogueReadFailure("proxyUnreachable");
  }
  if (response.status >= 500) {
    throw new CatalogueReadFailure("proxyUnavailable");
  }
  if (response.status !== 200) {
    throw new CatalogueReadFailure("proxyRejected");
  }
  try {
    return await response.json();
  } catch {
    throw new CatalogueReadFailure("catalogueInvalid");
  }
}

function outcomeOf(error: unknown): Outcome {
  if (error instanceof CatalogueReadFailure) {
    return error.outcome;
  }
  return "catalogueInvalid";
}

/*
 * Reads wisp-proxy's model list through the attestation gate now, then
 * intervalMs after a read that succeeded and retryMs after any other. A failed
 * read keeps the catalogue as it is. A read that changes the listed model IDs
 * calls onChange, awaited before the next read is scheduled; the first read
 * resolves firstRead once onChange is done. Only changes of outcome are
 * logged.
 */
export function startCatalogueRefresh(catalogue: LiveCatalogue, settings: CatalogueRefreshSettings, log: LogSink): CatalogueRefresh {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastOutcome: Outcome | undefined;
  const controller = new AbortController();

  const read = async (): Promise<void> => {
    const started = performance.now();
    let outcome: Outcome = "catalogueRead";
    let status = 200;
    let nextMs = settings.intervalMs;
    try {
      const models = catalogueModelsFrom(await readModels(settings, controller.signal), settings.policy);
      if (!stopped && catalogue.replace(models)) {
        await settings.onChange().catch(() => undefined);
      }
    } catch (error) {
      outcome = outcomeOf(error);
      status = 503;
      nextMs = settings.retryMs;
    }
    if (stopped) {
      return;
    }
    if (outcome !== lastOutcome) {
      lastOutcome = outcome;
      log({ route: catalogueRoute, status, durationMs: Math.round(performance.now() - started), outcome });
    }
    timer = setTimeout(() => void read(), nextMs);
    timer.unref();
  };

  return {
    firstRead: read(),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
    },
  };
}
