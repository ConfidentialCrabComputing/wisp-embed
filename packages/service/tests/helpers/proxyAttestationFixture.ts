import { generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { ExpectedDocument, ExpectedPinSetEntry } from "@confidentialcrabcomputing/attestation-schema";
import { parseConfig } from "../../src/config.js";
import type { ProxyAttestationSettings } from "../../src/proxyAttestation.js";
import { releaseMinimumPinsVersion } from "../../src/proxyPins.js";
import recorded from "../fixtures/proxy-attestation.json" with { type: "json" };

export const recordedAttestation = recorded;

const pinsKeys = generateKeyPairSync("ed25519");

export const testPinsPublicKey = pinsKeys.publicKey.export({ type: "spki", format: "pem" }).toString();

export const otherPinsKey = generateKeyPairSync("ed25519").privateKey;

const hourMs = 3_600_000;

export function recordedTime(offsetMs = 0): Date {
  return new Date(Date.parse(recorded.recordedAt) + offsetMs);
}

export function pinsDocument(change: Partial<ExpectedDocument> = {}): ExpectedDocument {
  return {
    schemaVersion: 1,
    version: releaseMinimumPinsVersion,
    issuedAt: recordedTime(-hourMs).toISOString(),
    pinSets: recorded.pins.map((set) => ({ label: "current", active: true, ...set })),
    ...change,
  };
}

export function otherIdentity(): ExpectedPinSetEntry[] {
  return pinsDocument().pinSets.map((set) => ({ ...set, mrtd: "00".repeat(48) }));
}

export function signedPins(document: unknown, privateKey: KeyObject = pinsKeys.privateKey): string {
  const payload = Buffer.from(JSON.stringify(document));
  return JSON.stringify({ payload: payload.toString("base64"), signature: sign(null, payload, privateKey).toString("base64") });
}

export function tamperedAttestation(): typeof recorded.attestation {
  const signature = recorded.attestation.session_sig;
  let flipped = "0";
  if (signature.at(-3) === "0") {
    flipped = "1";
  }
  return { ...recorded.attestation, session_sig: `${signature.slice(0, -3)}${flipped}${signature.slice(-2)}` };
}

export interface AttestationSources {
  pinsURL: string;
  pccsURL: string;
  requests: string[];
  set: (options: { pins?: string; pinsStatus?: number; pccsStatus?: number }) => void;
  close: () => Promise<void>;
}

export interface RecordedAnswer {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array<ArrayBuffer>;
}

export function recordedPCCS(path: string): RecordedAnswer | undefined {
  const entry = recorded.pccs.find((candidate) => candidate.path === path);
  if (!entry) {
    return undefined;
  }
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(entry.headers)) {
    if (value !== undefined) {
      headers[name] = value;
    }
  }
  let body = new Uint8Array(Buffer.from(entry.body ?? "", "utf8"));
  if (entry.bodyBase64 !== undefined) {
    body = new Uint8Array(Buffer.from(entry.bodyBase64, "base64"));
  }
  return { status: entry.status, headers, body };
}

/*
 * One port-0 server playing pins-worker's signed pins file and Phala's PCCS:
 * the pins are signed with the test key, and the PCCS answers are the ones
 * recorded with the proxy's quote, so the real verifier accepts them at the
 * recording time.
 */
export async function startAttestationSources(): Promise<AttestationSources> {
  const requests: string[] = [];
  let pins = signedPins(pinsDocument());
  let pinsStatus = 200;
  let pccsStatus = 200;
  const server = createServer((incoming, response) => {
    const path = incoming.url ?? "";
    requests.push(path);
    if (path === "/signed-pins.json") {
      response.writeHead(pinsStatus, { "content-type": "application/json" }).end(pins);
      return;
    }
    const entry = recordedPCCS(path.slice("/pccs".length));
    if (!path.startsWith("/pccs/") || !entry) {
      response.writeHead(404).end();
      return;
    }
    if (pccsStatus !== 200) {
      response.writeHead(pccsStatus).end();
      return;
    }
    response.writeHead(entry.status, entry.headers).end(entry.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    pinsURL: `${url}/signed-pins.json`,
    pccsURL: `${url}/pccs/tdx/certification/v4`,
    requests,
    set(options) {
      pins = options.pins ?? pins;
      pinsStatus = options.pinsStatus ?? pinsStatus;
      pccsStatus = options.pccsStatus ?? pccsStatus;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export function defaultProxyAttestation(): ProxyAttestationSettings {
  const parsed = parseConfig({ DATABASE_URL: "postgres://unused", PROXY_URL: "https://proxy.test", OIDC_ISSUER: "https://clerk.test", OIDC_CLIENT_ID: "client", PROXY_REFRESH_TOKEN: "token", ROOT_KEY: "ab".repeat(32) }).proxyAttestation;
  if (parsed === "off") {
    throw new Error("the proxy attestation must be on by default");
  }
  return parsed;
}

export function attestationSettings(sources: AttestationSources, change: Partial<ProxyAttestationSettings> = {}): ProxyAttestationSettings {
  return { ...defaultProxyAttestation(), pinsURL: sources.pinsURL, pinsPublicKey: testPinsPublicKey, pccsURL: sources.pccsURL, ...change };
}
