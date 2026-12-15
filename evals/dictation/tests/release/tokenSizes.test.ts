import { describe, expect, it } from "vitest";
import { bandwidthOf, chunkSizes, largestPromptVariables, longestExternalID, sdkChunkHeaders } from "../../src/release/tokenSizes.js";

const path = "/v1/assistants/00000000-0000-4000-8000-000000000000/realtime-dictations/00000000-0000-4000-8000-000000000001/acceptances/00000000-0000-4000-8000-000000000002/chunks/0";

describe("the chunk request's sizes", () => {
  it("pads a chunk with a short token to 8 KiB and seals it with the counter and the tag", () => {
    const sizes = chunkSizes(`wst_${"a".repeat(300)}`, path, 6400);
    expect(sizes.tokenBytes).toBe(304);
    expect(sizes.paddedBytes).toBe(8192);
    expect(sizes.frameBytes).toBe(8192 + 4 + 16);
  });

  it("pads a chunk with a 15 KB token to 32 KiB, under the 64 KiB small-upload boundary", () => {
    const sizes = chunkSizes(`wst_${"a".repeat(15_000)}`, path, 6400);
    expect(sizes.paddedBytes).toBe(32_768);
    expect(sizes.frameBytes).toBe(32_788);
  });

  it("counts the head, its length prefix and the body in the inner request", () => {
    const token = "wst_abc";
    const head = JSON.stringify({ method: "PUT", path, headers: sdkChunkHeaders(token) });
    expect(chunkSizes(token, path, 6400).innerRequestBytes).toBe(4 + head.length + 6400);
  });
});

describe("the upload bandwidth", () => {
  it("multiplies the frame by the pace and by the catch-up in flight", () => {
    expect(bandwidthOf(32_788, 5, 16, 6400)).toEqual({ chunksPerSecond: 5, bytesPerSecond: 163_940, bitsPerSecond: 1_311_520, audioBytesPerSecond: 32_000, overheadRatio: 163_940 / 32_000, catchUpInFlight: 16, inFlightBytes: 524_608 });
  });
});

describe("the longest legal Session Token inputs", () => {
  it("fills the Prompt Variables to exactly the cap in JSON bytes", () => {
    expect(new TextEncoder().encode(JSON.stringify(largestPromptVariables("plan", 8192))).byteLength).toBe(8192);
  });

  it("makes IDs of 256 characters that JSON escapes to 6 bytes each", () => {
    const externalID = longestExternalID();
    expect([...externalID]).toHaveLength(256);
    expect(JSON.stringify(externalID)).toHaveLength(256 * 6 + 2);
  });
});
