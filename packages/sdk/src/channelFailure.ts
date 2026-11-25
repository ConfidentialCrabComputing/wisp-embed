export type ChannelFailure =
  | { failure: "requestRejected" }
  | { failure: "responseLost" }
  | { failure: "streamBroken" }
  | { failure: "busy"; retryAt?: number }
  | { failure: "tooLarge" }
  | { failure: "channelFailed"; retryAt?: number }
  | { failure: "attestationFailed" };

export type HandshakeFailure = Extract<ChannelFailure, { failure: "channelFailed" | "attestationFailed" }>;

export class StreamBroken extends Error {
  readonly failure = "streamBroken";

  constructor() {
    super("streamBroken");
    this.name = "StreamBroken";
  }
}

export function withRetryAt<Name extends "busy" | "channelFailed">(failure: Name, retryAt: number | undefined): { failure: Name; retryAt?: number } {
  if (retryAt === undefined) {
    return { failure };
  }
  return { failure, retryAt };
}

export function closedError(): DOMException {
  return new DOMException("The channel was closed.", "AbortError");
}
