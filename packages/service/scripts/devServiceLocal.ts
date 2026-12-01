import { parseConfig } from "../src/config.js";
import { startService } from "../src/service.js";
import { fakeQuoteSource } from "../tests/helpers/fakeEnclave.js";

const config = parseConfig(process.env);
if (config.host !== "127.0.0.1" && config.host !== "localhost") {
  throw new Error("The local service listens on loopback only");
}

const service = await startService(config, undefined, {
  quoteSource: fakeQuoteSource(),
});
process.stderr.write(
  `${JSON.stringify({ level: "info", event: "listening", url: service.url, quote: "local fake, not attested" })}\n`,
);

async function stop(): Promise<void> {
  await service.close();
  process.exit(0);
}

process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
