export const channelVersion = 1;

export const keyLabel = new TextEncoder().encode("wisp-embed/channel/v1/key");

export const kdfLabel = new TextEncoder().encode("wisp-embed/channel/v1/kdf");

export const replayWindowSize = 1024;

export const refreshMs = 900_000;

export const lifetimeMs = 1_800_000;

export const retryMaxSeconds = 60;

export const handshakeWaitMs = 30_000;

export const keepaliveMs = 15_000;

export const idleMaxMs = 45_000;

export const coalesceMs = 50;

export const maxRequestPlaintext = 2 ** 25;

export const maxEventPlaintext = 2 ** 20;

export const tagBytes = 16;

export const minFrameBytes = 4 + tagBytes;

export const maxTunnelBody = maxRequestPlaintext + minFrameBytes;

export const maxDataLineCharacters = Math.ceil(((maxEventPlaintext + tagBytes) * 4) / 3);

export const maxCounter = 2 ** 32 - 1;

export const channelIDBytes = 16;

export const nonceBytes = 32;

export const publicKeyBytes = 65;

export const handshakePath = "/v1/handshake";

export const tunnelPathPrefix = "/v1/c/";

export const channelErrorStatuses = {
  bad_handshake: 400,
  attestation_unavailable: 503,
  busy: 429,
  unknown_channel: 404,
  bad_frame: 400,
  too_large: 413,
  counter_too_old: 409,
  counter_replayed: 409,
} as const;

export type ChannelErrorCode = keyof typeof channelErrorStatuses;


export const tunnelErrors: ChannelErrorCode[] = ["busy", "unknown_channel", "bad_frame", "too_large", "counter_too_old", "counter_replayed"];

export const idempotentMethods = ["GET", "HEAD", "PUT", "DELETE"];

export const nullBodyStatuses = [101, 103, 204, 205, 304];
