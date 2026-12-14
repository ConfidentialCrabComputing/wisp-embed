import { parseConfig } from "./config.js";
import { resolveRootKey } from "./rootKey.js";
import { startService } from "./service.js";

function logEvent(record: Record<string, string>): void {
  process.stderr.write(`${JSON.stringify({ level: "info", ...record })}\n`);
}

const config = parseConfig(process.env);
let close = async (): Promise<void> => undefined;

/*
 * Silent mode is the deploy pause: the image runs, so its quote can be
 * captured and its pins published, but nothing listens, so no browser reaches
 * it before the pins do. It still asks dstack for the root key, so an image
 * that cannot start fails here and not after its pins are public.
 */
if (config.silent) {
  await resolveRootKey(config.rootKey);
  setInterval(() => undefined, 2 ** 30);
  logEvent({ event: "silent" });
} else {
  const service = await startService(config);
  close = service.close;
  logEvent({ event: "listening", url: service.url, documentReaders: String(service.documentReaders) });
}

async function stop(): Promise<void> {
  await close();
  process.exit(0);
}

process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
