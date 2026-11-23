import { startService } from "../../src/service.js";
import type { ServiceConfig } from "../../src/config.js";
import { fakeQuoteSource } from "./fakeEnclave.js";

const { rootKey, ...rest } = JSON.parse(process.argv[2] ?? "{}") as Omit<ServiceConfig, "rootKey"> & { rootKey: string };
const service = await startService({ ...rest, dstackEndpoint: undefined, rootKey: Buffer.from(rootKey, "hex") }, () => undefined, { quoteSource: fakeQuoteSource() });
process.send?.({ url: service.url });
