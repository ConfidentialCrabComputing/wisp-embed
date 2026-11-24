import { createChannel } from "./channel.js";
import type { ChannelStatus } from "./channel.js";
import type { ChannelFailure } from "./channelFailure.js";

export interface ManagementClientOptions {
  serviceURL: string;
  getCredential: () => Promise<string>;
  verification?: "off";
  fetch?: typeof globalThis.fetch;
}

export interface ManagementRequest {
  method: string;
  path: string;
  body?: unknown;
  signal?: AbortSignal;
}

export interface ManagementClient {
  request: (request: ManagementRequest) => Promise<Response | ChannelFailure>;
  readonly status: ChannelStatus;
  close: () => void;
}

export function createManagementClient(options: ManagementClientOptions): ManagementClient {
  const channel = createChannel({ serviceURL: options.serviceURL, verification: options.verification, fetch: options.fetch });
  return {
    request: async (request) => {
      const credential = await options.getCredential();
      const headers: Record<string, string> = { authorization: `Bearer ${credential}` };
      let body: string | undefined;
      if (request.body !== undefined) {
        headers["content-type"] = "application/json";
        body = JSON.stringify(request.body);
      }
      return channel.request({ method: request.method, path: request.path, headers, body, signal: request.signal });
    },
    get status() {
      return channel.status();
    },
    close: channel.close,
  };
}
