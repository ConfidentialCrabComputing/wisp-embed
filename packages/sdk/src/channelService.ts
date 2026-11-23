import { concatBytes } from "@wisp-embed/protocol/channelBytes";
import type { Bytes } from "@wisp-embed/protocol/channelBytes";
import { idleMaxMs } from "@wisp-embed/protocol/channelConstants";
import type { Verification } from "./channelHandshake.js";

export interface ServiceSettings {
  origin: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
}

const localHostnames = ["localhost", "127.0.0.1", "[::1]"];

function pageHostname(): string | undefined {
  return (globalThis as { location?: { hostname?: string } }).location?.hostname;
}

/*
 * Checks the options a channel is created with and returns the service's
 * origin. The service URL is an http(s) root with no credentials, query or
 * fragment. Verification off is accepted only on exactly localhost,
 * 127.0.0.1 or [::1]: the page's own hostname in a browser, the service
 * URL's parsed hostname elsewhere.
 */
export function serviceOrigin(serviceURL: string, verification: Verification | undefined): string {
  const url = new URL(serviceURL);
  if (verification !== "off" && typeof verification?.verify !== "function") {
    throw new Error('A channel needs verification: "off" or a Verifier.');
  }
  if (verification === "off" && !localHostnames.includes(pageHostname() ?? url.hostname)) {
    throw new Error("Verification can be turned off only on localhost, 127.0.0.1 or [::1].");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.href !== `${url.origin}/`) {
    throw new Error("The service URL must be an http(s) origin with no credentials, path, query or fragment.");
  }
  return url.origin;
}

export function outerRequest(contentType: string, body: BodyInit, signal: AbortSignal): RequestInit {
  return { method: "POST", headers: { "Content-Type": contentType }, body, signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" };
}

export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) {
      stop();
    }
    signal.addEventListener("abort", stop, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function exactKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).sort().join("\n") === [...keys].sort().join("\n");
}

export function errorCode(text: string): string | undefined {
  const body = parseJSON(text);
  if (exactKeys(body, ["error"]) && typeof body.error === "string") {
    return body.error;
  }
  return undefined;
}

export function mediaType(value: string | null): string | undefined {
  return value?.split(";")[0]?.trim().toLowerCase();
}

/*
 * Reads a body that is not an open response, up to limit bytes: one over
 * the limit, or one on which no byte arrived for IDLE_MAX (empty chunks are
 * not bytes), throws.
 */
export async function boundedText(body: ReadableStream<Uint8Array> | null, limit: number, signal: AbortSignal): Promise<string> {
  if (!body) {
    return "";
  }
  const reader = body.getReader();
  const idle = new AbortController();
  let timer = setTimeout(() => idle.abort(), idleMaxMs);
  const stop = AbortSignal.any([signal, idle.signal]);
  const parts: Bytes[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await abortable(reader.read(), stop);
      if (chunk.done) {
        return new TextDecoder().decode(concatBytes(...parts));
      }
      if (chunk.value.length === 0) {
        continue;
      }
      size += chunk.value.length;
      if (size > limit) {
        throw new RangeError("The body is too long");
      }
      parts.push(new Uint8Array(chunk.value));
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(), idleMaxMs);
    }
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
  }
}
