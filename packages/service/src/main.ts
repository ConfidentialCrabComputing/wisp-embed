import { parseConfig } from "./config.js";
import { startService } from "./service.js";

const service = await startService(parseConfig(process.env));
process.stderr.write(`${JSON.stringify({ level: "info", event: "listening", url: service.url })}\n`);

async function stop(): Promise<void> {
  await service.close();
  process.exit(0);
}

process.once("SIGTERM", () => void stop());
process.once("SIGINT", () => void stop());
