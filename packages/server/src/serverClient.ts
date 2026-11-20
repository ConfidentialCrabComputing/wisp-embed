import { sessionTokenPath, sessionTokenSchema } from "@wisp-embed/protocol/sessionToken";
import type { SessionToken } from "@wisp-embed/protocol/sessionToken";
import { createChannel } from "@wisp-embed/sdk/channel";
import type { ChannelStatus } from "@wisp-embed/sdk/channel";
import type { ChannelFailure } from "@wisp-embed/sdk/channelFailure";

export interface ServerClientOptions {
  serviceURL: string;
  apiKey: string;
  verification?: "off";
  fetch?: typeof fetch;
}

export interface ServerRequest {
  method: string;
  path: string;
  body?: unknown;
  signal?: AbortSignal;
}

export interface MintOptions {
  assistantID: string;
  endUserID: string;
  promptVariables?: Record<string, string>;
}

export interface ServerClient {
  mintSessionToken: (options: MintOptions) => Promise<SessionToken>;
  request: (request: ServerRequest) => Promise<Response | ChannelFailure>;
  readonly status: ChannelStatus;
  close: () => void;
}

export type MintFailure = ChannelFailure | { failure: "refused"; httpStatus: number } | { failure: "unexpectedBody" };

export class MintFailed extends Error {
  constructor(
    message: string,
    readonly failure: MintFailure,
  ) {
    super(message);
    this.name = "MintFailed";
  }
}

export function createServerClient(options: ServerClientOptions): ServerClient {
  const channel = createChannel({ serviceURL: options.serviceURL, verification: options.verification, fetch: options.fetch });
  const request: ServerClient["request"] = (call) => {
    const headers: Record<string, string> = { authorization: `Bearer ${options.apiKey}` };
    let body: string | undefined;
    if (call.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(call.body);
    }
    return channel.request({ method: call.method, path: call.path, headers, body, signal: call.signal });
  };
  return {
    request,
    mintSessionToken: async (mint) => {
      const answer = await request({ method: "POST", path: sessionTokenPath(mint.assistantID), body: { endUserID: mint.endUserID, promptVariables: mint.promptVariables ?? {} } });
      if (!(answer instanceof Response)) {
        throw new MintFailed(`Minting a Session Token failed: ${answer.failure}`, answer);
      }
      if (answer.status !== 201) {
        await answer.body?.cancel();
        throw new MintFailed(`Minting a Session Token failed with HTTP ${answer.status}`, { failure: "refused", httpStatus: answer.status });
      }
      const minted = sessionTokenSchema.safeParse(await answer.json().catch(() => undefined));
      if (!minted.success) {
        throw new MintFailed("Minting a Session Token returned an unexpected body", { failure: "unexpectedBody" });
      }
      return minted.data;
    },
    get status() {
      return channel.status();
    },
    close: channel.close,
  };
}
