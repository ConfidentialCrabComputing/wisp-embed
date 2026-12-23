import type { LimitScope } from "@usewisp/embed-protocol/turn";
import type { ClientStatus } from "@usewisp/embed-sdk/clientStatus";

export type ConversationStatus = "disconnected" | "connecting" | "connected" | "error" | "limit" | "unavailable" | "attestation_failed";

export interface StatusValue {
  status: ConversationStatus;
  message?: string;
  retryAt?: string;
  limitScope?: LimitScope;
}

export interface StatusInputs {
  client?: ClientStatus;
  session: boolean;
  loading: boolean;
  failure?: string;
  tokenSourceFailure?: string;
}

const fromClient: Partial<Record<ClientStatus["state"], ConversationStatus>> = { limit: "limit", unavailable: "unavailable", attestationFailed: "attestation_failed" };

/*
 * The status shown for the client and the session: a failed verification
 * for good comes first, then the failure of the token source, which no
 * request of the service can clear, then what the client last learned about
 * the service (a limit or an unavailable service until a success), then a
 * session reading its history, then the last operation's own failure, then
 * whether a session is open.
 */
export function statusOf(inputs: StatusInputs): StatusValue {
  const client = inputs.client ?? { state: "ok" };
  if (inputs.tokenSourceFailure && client.state !== "attestationFailed") {
    return { status: "error", message: inputs.tokenSourceFailure };
  }
  const shown = fromClient[client.state];
  if (shown === "limit") {
    return { status: shown, retryAt: client.retryAt, limitScope: client.limitScope };
  }
  if (shown) {
    return { status: shown, retryAt: client.retryAt };
  }
  if (inputs.loading) {
    return { status: "connecting" };
  }
  if (inputs.failure) {
    return { status: "error", message: inputs.failure };
  }
  if (inputs.session) {
    return { status: "connected" };
  }
  return { status: "disconnected" };
}

export function sameStatus(first: StatusValue, second: StatusValue): boolean {
  return first.status === second.status && first.message === second.message && first.retryAt === second.retryAt && first.limitScope === second.limitScope;
}
