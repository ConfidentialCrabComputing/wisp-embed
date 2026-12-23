import type { WireExchange } from "./globalSetup.js";
import { markers } from "./markers.js";

export const outerHeaders = ["access-control-allow-origin", "access-control-expose-headers", "access-control-allow-methods", "access-control-allow-headers", "access-control-max-age", "cache-control", "content-type", "content-length", "date", "connection", "keep-alive", "transfer-encoding"];

export function fromChromium(exchange: WireExchange): boolean {
  return String(exchange.requestHeaders["user-agent"]).includes("Chrome");
}

export function ambientState(): void {
  document.cookie = `wispSession=${markers.cookie}; path=/`;
  const policy = document.createElement("meta");
  policy.name = "referrer";
  policy.content = "unsafe-url";
  document.head.append(policy);
}
