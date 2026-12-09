import { sessionTokenPath, sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import type { ChannelFailure } from "@usewisp/embed-sdk/channelFailure";
import { createManagementClient } from "@usewisp/embed-sdk/managementClient";
import type { ChannelStatus } from "@usewisp/embed-sdk/channel";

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
  usageGroupID?: string;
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
  const client = createManagementClient({ serviceURL: options.serviceURL, getCredential: async () => options.apiKey, verification: options.verification, fetch: options.fetch });
  const request: ServerClient["request"] = client.request;
  return {
    request,
    mintSessionToken: async (mint) => {
      const body = { endUserID: mint.endUserID, usageGroupID: mint.usageGroupID, promptVariables: mint.promptVariables ?? {} };
      const answer = await request({ method: "POST", path: sessionTokenPath(mint.assistantID), body });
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
      return client.status;
    },
    close: client.close,
  };
}
