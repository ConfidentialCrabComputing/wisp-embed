import { DstackClient } from "@phala/dstack-sdk";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";

export interface Attestation {
  quote: string;
  eventLog: string;
  info: { composeHash: string; appCompose: string };
}

export interface QuoteSource {
  quote: (reportData: Bytes) => Promise<Attestation>;
}

function withoutHexPrefix(value: string): string {
  if (value.startsWith("0x")) {
    return value.slice(2);
  }
  return value;
}

export function dstackQuoteSource(endpoint?: string): QuoteSource {
  return {
    quote: async (reportData) => {
      const client = new DstackClient(endpoint);
      const [quoted, info] = await Promise.all([client.getQuote(reportData), client.info()]);
      return {
        quote: Buffer.from(withoutHexPrefix(quoted.quote), "hex").toString("base64"),
        eventLog: Buffer.from(quoted.event_log, "utf8").toString("base64"),
        info: { composeHash: info.compose_hash, appCompose: info.tcb_info.app_compose },
      };
    },
  };
}
