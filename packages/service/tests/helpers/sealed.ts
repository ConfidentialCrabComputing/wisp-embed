import { nullBodyStatuses } from "@usewisp/embed-protocol/channelConstants";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { createChannel } from "@usewisp/embed-sdk/channel";
import type { Channel } from "@usewisp/embed-sdk/channel";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import type { ServerClient } from "@usewisp/embed-server/serverClient";
import { exchange, openChannel } from "./fakeEnclave.js";
import type { TestChannel } from "./fakeEnclave.js";

const channels = new Map<string, Channel>();
const originChannels = new Map<string, { channel: TestChannel; counter: number }>();
const servers = new Map<string, ServerClient>();

function channelTo(serviceURL: string): Channel {
  let channel = channels.get(serviceURL);
  if (!channel) {
    channel = createChannel({ serviceURL, verification: "off" });
    channels.set(serviceURL, channel);
  }
  return channel;
}

async function bodyOf(body: BodyInit | null | undefined): Promise<Uint8Array | string | undefined> {
  if (body === undefined || body === null) {
    return undefined;
  }
  if (typeof body === "string") {
    return body;
  }
  return new Uint8Array(await new Response(body).arrayBuffer());
}

async function withOuterOrigin(serviceURL: string, origin: string, head: { method: string; path: string; headers: Record<string, string> }, body: Uint8Array | string | undefined): Promise<Response> {
  let open = originChannels.get(serviceURL);
  if (!open) {
    open = { channel: await openChannel(serviceURL), counter: 0 };
    originChannels.set(serviceURL, open);
  }
  open.counter += 1;
  let bytes: Uint8Array | undefined;
  if (typeof body === "string") {
    bytes = new TextEncoder().encode(body);
  } else {
    bytes = body;
  }
  const reply = await exchange(open.channel, open.counter, head, bytes, { origin });
  let replyBody: BodyInit | null = reply.body;
  if (nullBodyStatuses.includes(reply.head.status)) {
    replyBody = null;
  }
  return new Response(replyBody, { status: reply.head.status, headers: reply.head.headers });
}

export async function serviceFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input));
  const { origin, ...headers } = Object.fromEntries(new Headers(init.headers));
  const head = { method: init.method ?? "GET", path: `${url.pathname}${url.search}`, headers };
  const body = await bodyOf(init.body);
  if (origin !== undefined) {
    return withOuterOrigin(url.origin, origin, head, body);
  }
  const answer = await channelTo(url.origin).request({ ...head, body, signal: init.signal ?? undefined });
  if (!(answer instanceof Response)) {
    throw new TypeError(`The channel failed: ${answer.failure}`);
  }
  return answer;
}

export interface MintOptions {
  serviceURL: string;
  apiKey: string;
  assistantID: string;
  endUserID: string;
  usageGroupID?: string;
  promptVariables?: Record<string, string>;
}

export function mintSessionToken(options: MintOptions): Promise<SessionToken> {
  const name = `${options.serviceURL} ${options.apiKey}`;
  let server = servers.get(name);
  if (!server) {
    server = createServerClient({ serviceURL: options.serviceURL, apiKey: options.apiKey, verification: "off" });
    servers.set(name, server);
  }
  return server.mintSessionToken({ assistantID: options.assistantID, endUserID: options.endUserID, usageGroupID: options.usageGroupID, promptVariables: options.promptVariables });
}
