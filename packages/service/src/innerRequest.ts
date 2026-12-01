import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { z } from "zod";

const innerOrigin = "http://enclave";
const methodPattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/;
const headerValuePattern = /^[^\r\n]*$/;
const pathPattern = /^\/(?!\/)(?:[A-Za-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9A-Fa-f]{2})*$/;
const bodylessMethods = ["GET", "HEAD"];

const headSchema = z.strictObject({
  method: z.string().regex(methodPattern),
  path: z.string().regex(pathPattern),
  headers: z.record(z.string().regex(headerNamePattern), z.string().regex(headerValuePattern)),
});

/*
 * Builds the Request the router sees from a sealed head and body, or nothing
 * when the head is not an exact one: a method token, an origin-form path, and
 * lower-case header names with values on one line. The origin is the outer
 * request's, never the sealed one, and the declared length is the real one so
 * that the router's body limits hold.
 */
export function innerRequest(head: unknown, body: Bytes, outerOrigin: string | undefined): Request | undefined {
  const parsed = headSchema.safeParse(head);
  if (!parsed.success) {
    return undefined;
  }
  const { method, path, headers } = parsed.data;
  const bodyless = bodylessMethods.includes(method.toUpperCase());
  if (bodyless && body.length > 0) {
    return undefined;
  }
  try {
    const requestHeaders = new Headers(headers);
    requestHeaders.delete("origin");
    if (outerOrigin !== undefined) {
      requestHeaders.set("origin", outerOrigin);
    }
    let requestBody: Bytes | null = null;
    if (!bodyless) {
      requestBody = body;
      requestHeaders.set("content-length", String(body.length));
    }
    return new Request(new URL(path, innerOrigin), { method, headers: requestHeaders, body: requestBody });
  } catch {
    return undefined;
  }
}
