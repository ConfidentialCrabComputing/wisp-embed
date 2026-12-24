import { useState } from "react";
import { fromB64u, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { enrollmentPublicKeySchema } from "@usewisp/embed-protocol/enrollment";
import { presentationSchema } from "@usewisp/embed-protocol/installation";
import { packOf } from "@wisp-embed/connector/packs";
import { z } from "zod";
import { originOf } from "./installPreset.js";

const parameter = "request";
const storageKey = "wispSiteRequest";
const progressKey = "wispConnectProgress";
const maxRequestLength = 4000;
const requestMilliseconds = 59 * 60 * 1000;

const siteFields = {
  v: z.literal(1),
  siteOrigin: z.string().refine((value) => originOf(value) === value),
  siteName: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]*$/u),
  state: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
  returnURL: z.url(),
};

const onSite = (siteOrigin: string, addresses: string[]) => addresses.every((address) => new URL(address).origin === siteOrigin);

const connectSchema = z
  .object({
    ...siteFields,
    pack: z.string().refine((key) => packOf(key) !== undefined),
    publicKey: enrollmentPublicKeySchema,
    contentURL: z.url(),
    helpURL: presentationSchema.shape.helpURL.default(""),
    locale: z.enum(["en", "fr"]).default("en"),
    shown: z.boolean().default(false),
    accent: z.string().toLowerCase().regex(/^#[0-9a-f]{6}$/).optional().catch(undefined),
  })
  .refine((request) => onSite(request.siteOrigin, [request.returnURL, request.contentURL]));

const disconnectSchema = z
  .object({ ...siteFields, installationID: z.uuid(), staffAssistantID: z.uuid(), keyID: z.uuid() })
  .refine((request) => onSite(request.siteOrigin, [request.returnURL]));

export type ConnectRequest = z.infer<typeof connectSchema>;
export type DisconnectRequest = z.infer<typeof disconnectSchema>;
export type SiteRequest = { kind: "connect"; request: ConnectRequest; expiresAt: number } | { kind: "disconnect"; request: DisconnectRequest; expiresAt: number };

interface Kept {
  kind: SiteRequest["kind"];
  written: string;
  since: number;
}

function parsed<T>(schema: z.ZodType<T>, text: string): T | undefined {
  const bytes = fromB64u(text);
  if (!bytes || text.length > maxRequestLength) {
    return undefined;
  }
  try {
    return schema.safeParse(JSON.parse(new TextDecoder().decode(bytes))).data;
  } catch {
    return undefined;
  }
}

export function parseConnectRequest(text: string): ConnectRequest | undefined {
  return parsed(connectSchema, text);
}

export function parseDisconnectRequest(text: string): DisconnectRequest | undefined {
  return parsed(disconnectSchema, text);
}

function addressOf(path: string, request: object): string {
  return `${path}?${parameter}=${toB64u(new TextEncoder().encode(JSON.stringify(request)))}`;
}

export function connectAddress(consoleURL: string, request: ConnectRequest): string {
  return addressOf(`${consoleURL}/connect`, request);
}

export function disconnectAddress(consoleURL: string, request: DisconnectRequest): string {
  return addressOf(`${consoleURL}/disconnect`, request);
}

function readKept(): Kept | undefined {
  try {
    return (JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as Kept | null) ?? undefined;
  } catch {
    return undefined;
  }
}

/*
 * The request an extension opened the Console with. It is kept for this tab
 * and taken out of the address, because a Member who signs in, creates an
 * Organization or waits for an approval first comes back without the query.
 * Every address in it belongs to the one site that the Member is shown, so
 * the answer can only go back there, and it carries no secret. The site
 * forgets a connect request one hour after it made it, so the Console stops
 * a minute earlier.
 */
export function readSiteRequest(): SiteRequest | undefined {
  const { pathname, search, hash } = window.location;
  const written = new URLSearchParams(search).get(parameter);
  if (written) {
    if (readKept()?.written !== written) {
      let kind: SiteRequest["kind"] = "connect";
      if (pathname === "/disconnect") {
        kind = "disconnect";
      }
      sessionStorage.setItem(storageKey, JSON.stringify({ kind, written, since: Date.now() } satisfies Kept));
    }
    window.history.replaceState(window.history.state, "", `${pathname}${hash}`);
  }
  const kept = readKept();
  if (!kept) {
    return undefined;
  }
  const expiresAt = kept.since + requestMilliseconds;
  if (kept.kind === "disconnect") {
    const request = parseDisconnectRequest(kept.written);
    return request && { kind: "disconnect", request, expiresAt };
  }
  const request = parseConnectRequest(kept.written);
  return request && { kind: "connect", request, expiresAt };
}

export function useSiteRequest(): SiteRequest | undefined {
  const [asked] = useState(readSiteRequest);
  return asked;
}

/** The site that waits to be connected, for the screens that a person crosses before the Connect screen. */
export function useConnecting(): ConnectRequest | undefined {
  const asked = useSiteRequest();
  if (asked?.kind === "connect") {
    return asked.request;
  }
  return undefined;
}

export function forgetSiteRequest(): void {
  sessionStorage.removeItem(storageKey);
  sessionStorage.removeItem(progressKey);
}

export function openAddress(address: string): void {
  window.location.assign(address);
}

/** What was already created for this very request, so that a reload goes on instead of creating it twice. */
export function readProgress(request: ConnectRequest): object {
  try {
    const stored = JSON.parse(sessionStorage.getItem(progressKey) ?? "{}") as { state?: string; made?: object };
    if (stored.state === request.state) {
      return stored.made ?? {};
    }
  } catch {
    return {};
  }
  return {};
}

export function keepProgress(request: ConnectRequest, made: object): void {
  sessionStorage.setItem(progressKey, JSON.stringify({ state: request.state, made }));
}

export interface Connected {
  installationID: string;
  staffAssistantID: string;
  keyID: string;
}

export function hostOf(siteOrigin: string): string {
  return new URL(siteOrigin).host;
}

function answerTo(request: { returnURL: string; state: string }, answer: Record<string, string>): string {
  const address = new URL(request.returnURL);
  for (const [name, value] of Object.entries({ ...answer, state: request.state })) {
    address.searchParams.set(name, value);
  }
  return address.href;
}

export function returnAddress(request: ConnectRequest, connected: Connected & { publicAssistantID: string }): string {
  return answerTo(request, { ...connected });
}

/** Back to the shop, which says that nothing changed. */
export function cancelledAddress(returnURL: string): string {
  const address = new URL(returnURL);
  address.searchParams.set("wispNotice", "cancelled");
  return address.href;
}

export function disconnectedAddress(request: DisconnectRequest): string {
  return answerTo(request, { disconnected: "1" });
}
