import { createPublicKey, verify } from "node:crypto";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import { vi } from "vitest";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";
import { generateEnrollmentKey } from "../src/enrollmentKeys.js";
import type { GeneratedKey } from "../src/enrollmentKeys.js";
import type { SignedConnection } from "../src/signedRequests.js";

export const serviceURL = "http://127.0.0.1:8787";
export const wispOrganizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
export const keyID = "k".repeat(22);

export type InnerFetch = ReturnType<typeof vi.fn<typeof fetch>>;

export function jsonAnswer(status: number, body?: unknown): Response {
  if (body === undefined) {
    return new Response(null, { status });
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function answering(status: number, body?: unknown): InnerFetch {
  return vi.fn<typeof fetch>(async () => jsonAnswer(status, body));
}

export function connectionOf(inner: typeof fetch): SignedConnection {
  return { serviceURL, verification: "off", fetch: sealedFetch(inner) };
}

export function sentBodies(inner: InnerFetch): Record<string, unknown>[] {
  return inner.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
}

export function sentBody(inner: InnerFetch): Record<string, unknown> {
  return sentBodies(inner)[0] ?? {};
}

export function sentPaths(inner: InnerFetch): string[] {
  return inner.mock.calls.map(([url]) => new URL(String(url)).pathname);
}

export function verifies(
  message: Uint8Array,
  publicKey: string,
  signature: string,
): boolean {
  return verify(
    null,
    message,
    createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: publicKey },
      format: "jwk",
    }),
    Buffer.from(signature, "base64url"),
  );
}

export async function signingFor(inner: InnerFetch) {
  const signer = await generateEnrollmentKey();
  return {
    signer,
    signing: {
      connection: connectionOf(inner),
      signer,
      organizationID: wispOrganizationID.toUpperCase(),
    },
  };
}

export function requestIDOf(sent: { requestID: string }): Uint8Array<ArrayBuffer> {
  return fromB64u(sent.requestID) ?? new Uint8Array(0);
}

export function signs(
  signer: GeneratedKey,
  message: Uint8Array,
  signature: string,
): boolean {
  return verifies(message, signer.publicKey, signature);
}
