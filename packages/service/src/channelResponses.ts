import { channelErrorStatuses } from "@usewisp/embed-protocol/channelConstants";
import type { ChannelErrorCode } from "@usewisp/embed-protocol/channelConstants";

export interface Refusal {
  code: ChannelErrorCode;
  retryAfter?: string;
}

const exposedHeaders = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "Retry-After",
  "cache-control": "no-store",
};

const preflightHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST",
  "access-control-allow-headers": "Content-Type",
  "access-control-max-age": "1800",
  "cache-control": "no-store",
};

export function answer(body: BodyInit | null, status: number, contentType?: string): Response {
  const headers = new Headers(exposedHeaders);
  if (contentType !== undefined) {
    headers.set("content-type", contentType);
  }
  return new Response(body, { status, headers });
}

export function refused(refusal: Refusal): Response {
  const response = answer(JSON.stringify({ error: refusal.code }), channelErrorStatuses[refusal.code], "application/json");
  if (refusal.retryAfter !== undefined) {
    response.headers.set("retry-after", refusal.retryAfter);
  }
  return response;
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: preflightHeaders });
}
