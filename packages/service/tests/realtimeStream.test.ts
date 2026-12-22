import { readSSE } from "@usewisp/embed-protocol/sse";
import { describe, expect, it } from "vitest";
import type { AllowanceLedger } from "../src/realtimeAllowance.js";
import type { RealtimeOutcome, RealtimeUpstream } from "../src/realtimeProxy.js";
import { startRealtimeStream } from "../src/realtimeStream.js";
import type { StreamEnd } from "../src/realtimeStream.js";

interface Fixture {
  clock: { at: number };
  writes: number[];
  reserved: number[];
  ends: StreamEnd[];
  upstream: { committed: boolean; aborted: boolean; answer: (outcome: RealtimeOutcome) => void; holdWrites: boolean; failWrites: boolean };
  ledger: { fail: boolean; closed: number[]; onReserve: () => void; grantMs: number | undefined };
  trust: { trusted: boolean };
  stream: ReturnType<typeof startRealtimeStream>;
}

function audio(bytes = 6_400): Uint8Array {
  return new Uint8Array(bytes);
}

async function settle(): Promise<void> {
  for (let round = 0; round < 20; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function fixture(roomBytes = 16_384): Fixture {
  const clock = { at: 0 };
  const writes: number[] = [];
  const reserved: number[] = [];
  const ends: StreamEnd[] = [];
  let answer: (outcome: RealtimeOutcome) => void = () => undefined;
  const upstreamState = {
    committed: false,
    aborted: false,
    answer: (outcome: RealtimeOutcome) => answer(outcome),
    holdWrites: false,
    failWrites: false,
  };
  const upstream: RealtimeUpstream = {
    write: (bytes) => {
      if (upstreamState.failWrites) {
        return Promise.reject(new Error("closed"));
      }
      if (upstreamState.holdWrites) {
        return new Promise(() => undefined);
      }
      writes.push(bytes.byteLength);
      return Promise.resolve();
    },
    commit: () => {
      upstreamState.committed = true;
    },
    abort: () => {
      upstreamState.aborted = true;
      answer({ kind: "failed" });
    },
    outcome: new Promise((resolve) => {
      answer = resolve;
    }),
  };
  const ledgerState: Fixture["ledger"] = { fail: false, closed: [], onReserve: () => undefined, grantMs: undefined };
  const trust = { trusted: true };
  const ledger: AllowanceLedger = {
    reserve: (throughMs) => {
      if (ledgerState.fail) {
        return Promise.reject(new Error("ledger down"));
      }
      reserved.push(throughMs);
      ledgerState.onReserve();
      if (ledgerState.grantMs !== undefined && ledgerState.grantMs < throughMs) {
        return Promise.resolve({ throughMs: ledgerState.grantMs, retryAt: "2026-01-02T00:00:00.000Z" });
      }
      return Promise.resolve({ throughMs });
    },
    forwarded: () => undefined,
    close: (forwardedMs) => {
      ledgerState.closed.push(forwardedMs);
      return Promise.resolve();
    },
  };
  const stream = startRealtimeStream({ upstream, ledger, language: "fr", roomBytes, now: () => clock.at, trusted: () => trust.trusted, onEnd: (end) => ends.push(end) });
  return { clock, writes, reserved, ends, upstream: upstreamState, ledger: ledgerState, trust, stream };
}

async function events(f: Fixture): Promise<unknown[]> {
  f.stream.events.close();
  const response = f.stream.events.stream(0);
  const seen: unknown[] = [];
  const reader = readSSE(response.body as ReadableStream<Uint8Array>);
  const timer = setTimeout(() => f.stream.events.close(), 200);
  for await (const event of reader) {
    seen.push(JSON.parse(event.data));
  }
  clearTimeout(timer);
  return seen;
}

async function steadyChunks(f: Fixture, from: number, count: number): Promise<void> {
  for (let index = from; index < from + count; index += 1) {
    f.stream.chunk(index, audio());
    f.clock.at += 200;
    f.stream.tick();
    await settle();
  }
}

describe("a realtime dictation stream", () => {
  it("forwards chunks in index order, drops a repeated one, and reserves every whole second waiting before forwarding", async () => {
    const f = fixture();
    expect(f.stream.chunk(1, audio())).toBe("ok");
    expect(f.stream.chunk(0, audio())).toBe("ok");
    expect(f.stream.chunk(0, audio())).toBe("ok");
    await settle();
    expect(f.writes).toEqual([6_400, 6_400]);
    expect(f.reserved).toEqual([1_000]);
    await steadyChunks(f, 2, 4);
    expect(f.writes).toHaveLength(6);
    expect(f.reserved).toEqual([1_000, 2_000]);
  });

  it.each<[string, (f: Fixture) => void, string]>([
    ["a chunk of another size", (f) => f.stream.chunk(0, audio(6_398)), "invalidChunk"],
    ["a chunk more than 32 indexes ahead", (f) => f.stream.chunk(33, audio()), "chunkTooFarAhead"],
    [
      "no audio 5 seconds after acceptance",
      (f) => {
        f.clock.at = 5_000;
        f.stream.tick();
      },
      "noAudio",
    ],
    [
      "a gap unfilled after 5 seconds",
      (f) => {
        f.stream.chunk(0, audio());
        f.stream.chunk(2, audio());
        f.clock.at = 4_999;
        f.stream.tick();
        f.clock.at = 5_000;
        f.stream.tick();
      },
      "gapNotFilled",
    ],
    [
      "no new chunk for 15 seconds, a repeated one included",
      (f) => {
        f.stream.chunk(0, audio());
        f.clock.at = 10_000;
        f.stream.chunk(0, audio());
        f.clock.at = 15_001;
        f.stream.tick();
      },
      "noChunk",
    ],
  ])("ends as a failure on %s", async (_label, act, reason) => {
    const f = fixture();
    act(f);
    await settle();
    expect(f.ends).toEqual([{ kind: "failed", forwardedMs: expect.any(Number) }]);
    expect(f.upstream.aborted).toBe(true);
    expect(await events(f)).toEqual([{ type: "failed", eventID: 1, reason }]);
  });

  it("forwards only the audio the allowance grants, then gives the limit with its reset, commits on its own, drops later chunks and the stop, and does not confirm the final text", async () => {
    const f = fixture();
    f.ledger.grantMs = 1_000;
    for (let index = 0; index < 8; index += 1) {
      expect(f.stream.chunk(index, audio())).toBe("ok");
    }
    await settle();
    expect(f.writes).toHaveLength(5);
    expect(f.upstream.committed).toBe(true);
    expect(f.stream.chunk(8, audio())).toBe("ok");
    expect(f.stream.chunk(40, audio())).toBe("ok");
    expect(f.stream.stop(9)).toBe("ok");
    f.clock.at = 20_000;
    f.stream.tick();
    expect(f.ends).toEqual([]);
    f.upstream.answer({ kind: "done", text: "Bonjour." });
    await settle();
    expect(f.writes).toHaveLength(5);
    expect(f.ends).toEqual([{ kind: "final", forwardedMs: 1_000 }]);
    expect(await events(f)).toEqual([
      { type: "limit", eventID: 1, retryAt: "2026-01-02T00:00:00.000Z" },
      { type: "commit", eventID: 2 },
      { type: "final", eventID: 3, text: "Bonjour.", confirmed: false },
    ]);
  });

  it("keeps the limit event of a spent allowance, with its reset, when a later delta comes near the room", async () => {
    const f = fixture(2_048);
    f.ledger.grantMs = 1_000;
    for (let index = 0; index < 8; index += 1) {
      f.stream.chunk(index, audio());
    }
    await settle();
    f.stream.delta("x".repeat(1_500));
    f.upstream.answer({ kind: "done", text: "Bonjour." });
    await settle();
    const seen = await events(f);
    expect(seen.filter((event) => (event as { type: string }).type === "limit")).toEqual([{ type: "limit", eventID: 1, retryAt: "2026-01-02T00:00:00.000Z" }]);
  });

  it("ends with an empty final text, without an empty commit, when the allowance grants nothing", async () => {
    const f = fixture();
    f.ledger.grantMs = 0;
    f.stream.chunk(0, audio());
    await settle();
    expect(f.writes).toEqual([]);
    expect(f.upstream.committed).toBe(false);
    expect(f.upstream.aborted).toBe(true);
    expect(f.ends).toEqual([{ kind: "final", forwardedMs: 0 }]);
    expect(await events(f)).toEqual([
      { type: "limit", eventID: 1, retryAt: "2026-01-02T00:00:00.000Z" },
      { type: "final", eventID: 2, text: "", confirmed: false },
    ]);
  });

  it("fails as distrusted, without committing, when the allowance ends after wisp-proxy is no longer trusted", async () => {
    const f = fixture();
    f.ledger.grantMs = 0;
    f.ledger.onReserve = () => {
      f.trust.trusted = false;
    };
    f.stream.chunk(0, audio());
    await settle();
    expect(f.upstream.committed).toBe(false);
    expect(f.ends).toEqual([{ kind: "failed", forwardedMs: 0 }]);
  });

  it("commits once every chunk up to the stop is forwarded, and gives the done text as the final text", async () => {
    const f = fixture();
    await steadyChunks(f, 0, 3);
    f.stream.delta("Bonjour");
    expect(f.stream.stop(2)).toBe("ok");
    expect(f.stream.stop(2)).toBe("ok");
    expect(f.stream.stop(3)).toBe("invalidStop");
    await settle();
    expect(f.upstream.committed).toBe(true);
    f.upstream.answer({ kind: "done", text: "Bonjour." });
    await settle();
    expect(f.ends).toEqual([{ kind: "final", forwardedMs: 600 }]);
    expect(await events(f)).toEqual([
      { type: "commit", eventID: 2 },
      { type: "final", eventID: 3, text: "Bonjour.", confirmed: true },
    ]);
  });

  it("waits for missing chunks below the stop and fails when they do not come within 5 seconds", async () => {
    const f = fixture();
    f.stream.chunk(0, audio());
    f.stream.stop(2);
    await settle();
    expect(f.upstream.committed).toBe(false);
    f.stream.chunk(1, audio());
    f.clock.at = 5_000;
    f.stream.tick();
    expect(f.ends[0]?.kind).toBe("failed");
  });

  it("refuses a stop more than 15 seconds after the last new chunk, or below a chunk received", async () => {
    const late = fixture();
    late.stream.chunk(0, audio());
    late.clock.at = 15_001;
    expect(late.stream.stop(0)).toBe("ended");
    const below = fixture();
    below.stream.chunk(0, audio());
    below.stream.chunk(1, audio());
    expect(below.stream.stop(0)).toBe("invalidStop");
  });

  it("fails on a done answer before the commit or a failed one", async () => {
    const early = fixture();
    early.stream.chunk(0, audio());
    early.upstream.answer({ kind: "done", text: "x" });
    await settle();
    expect(await events(early)).toEqual([{ type: "failed", eventID: 1, reason: "providerFailed" }]);
  });

  it("sends an idle event when 20 seconds of audio forwarded at least 15 seconds ago brought no new text, then fails without a stop within 20 seconds", async () => {
    const f = fixture();
    await steadyChunks(f, 0, 2);
    f.stream.delta("Bonjour");
    await steadyChunks(f, 2, 173);
    expect(f.clock.at).toBe(35_000);
    expect(await events(f)).toEqual([{ type: "partial", eventID: 1, offset: 0, text: "Bonjour" }]);
    await steadyChunks(f, 175, 2);
    expect(await events(f)).toEqual([
      { type: "partial", eventID: 1, offset: 0, text: "Bonjour" },
      { type: "idle", eventID: 2 },
    ]);
    await steadyChunks(f, 177, 98);
    expect(f.ends).toEqual([]);
    await steadyChunks(f, 275, 2);
    expect((await events(f)).at(-1)).toEqual({ type: "failed", eventID: 3, reason: "noStop" });
  });

  it("sends a limit event near the room and cuts the final text at a word boundary, not confirmed", async () => {
    const f = fixture(2_048);
    await steadyChunks(f, 0, 1);
    f.stream.delta("mot ".repeat(300));
    expect(await events(f)).toMatchObject([{ type: "partial" }, { type: "limit", eventID: 2 }]);
    f.stream.stop(0);
    await settle();
    f.upstream.answer({ kind: "done", text: "mot ".repeat(600) });
    await settle();
    const final = (await events(f)).at(-1) as { text: string; confirmed: boolean };
    expect(final.confirmed).toBe(false);
    expect(new TextEncoder().encode(final.text).byteLength).toBeLessThanOrEqual(2_048);
    expect(final.text.endsWith("mot ")).toBe(true);
  });

  it.each<[string, (f: Fixture) => void, string]>([
    [
      "a ledger write that still fails",
      (f) => {
        f.ledger.fail = true;
      },
      "ledgerFailed",
    ],
    [
      "a closed provider request",
      (f) => {
        f.upstream.failWrites = true;
      },
      "providerFailed",
    ],
  ])("fails on %s", async (_label, act, reason) => {
    const f = fixture();
    act(f);
    f.stream.chunk(0, audio());
    await settle();
    expect(await events(f)).toEqual([{ type: "failed", eventID: 1, reason }]);
  });

  it("fails when audio waits more than 10 seconds to be forwarded or more than 30 seconds of it is held", async () => {
    const stalled = fixture();
    stalled.upstream.holdWrites = true;
    stalled.stream.chunk(0, audio());
    stalled.stream.chunk(1, audio());
    await settle();
    stalled.clock.at = 10_001;
    stalled.stream.tick();
    expect(await events(stalled)).toEqual([{ type: "failed", eventID: 1, reason: "forwardingStalled" }]);
    const reordered = fixture();
    reordered.stream.chunk(0, audio());
    reordered.stream.chunk(2, audio());
    await settle();
    reordered.upstream.holdWrites = true;
    reordered.clock.at = 4_900;
    reordered.stream.chunk(1, audio());
    await settle();
    reordered.clock.at = 10_001;
    reordered.stream.tick();
    expect(await events(reordered)).toEqual([{ type: "failed", eventID: 1, reason: "forwardingStalled" }]);
    const full = fixture();
    full.upstream.holdWrites = true;
    for (let index = 0; index <= 150; index += 1) {
      full.stream.chunk(index, audio());
    }
    await settle();
    expect(await events(full)).toEqual([{ type: "failed", eventID: 1, reason: "heldAudioFull" }]);
  });

  it.each<[string, (f: Fixture) => void]>([
    [
      "before a chunk goes out",
      (f) => {
        f.trust.trusted = false;
      },
    ],
    [
      "while its reservation is written",
      (f) => {
        f.ledger.onReserve = () => {
          f.trust.trusted = false;
        };
      },
    ],
  ])("fails as proxyDistrusted, without sending the audio, once the check stops trusting it %s", async (_label, act) => {
    const f = fixture();
    act(f);
    f.stream.chunk(0, audio());
    await settle();
    expect(f.writes).toEqual([]);
    expect(await events(f)).toEqual([{ type: "failed", eventID: 1, reason: "proxyDistrusted" }]);
  });

  it("fails as proxyDistrusted instead of committing or giving the final text once the check stops trusting it", async () => {
    const committing = fixture();
    await steadyChunks(committing, 0, 1);
    committing.trust.trusted = false;
    expect(committing.stream.stop(0)).toBe("ended");
    expect(committing.upstream.committed).toBe(false);
    expect(await events(committing)).toEqual([{ type: "failed", eventID: 1, reason: "proxyDistrusted" }]);
    const finishing = fixture();
    await steadyChunks(finishing, 0, 1);
    finishing.stream.stop(0);
    await settle();
    finishing.trust.trusted = false;
    finishing.upstream.answer({ kind: "done", text: "Bonjour." });
    await settle();
    expect(await events(finishing)).toEqual([
      { type: "commit", eventID: 1 },
      { type: "failed", eventID: 2, reason: "proxyDistrusted" },
    ]);
  });

  it("fails as proxyDistrusted without keeping partial text that arrives once the check stops trusting it, live or on resume", async () => {
    const f = fixture();
    await steadyChunks(f, 0, 1);
    const live = readSSE(f.stream.events.stream(0).body as ReadableStream<Uint8Array>);
    f.trust.trusted = false;
    f.stream.delta("Bonjour");
    await settle();
    f.stream.events.close();
    const seen: unknown[] = [];
    for await (const event of live) {
      seen.push(JSON.parse(event.data));
    }
    const failed = [{ type: "failed", eventID: 1, reason: "proxyDistrusted" }];
    expect(seen).toEqual(failed);
    expect(await events(f)).toEqual(failed);
  });

  it("ends without an event when cancelled", async () => {
    const f = fixture();
    f.stream.chunk(0, audio());
    await settle();
    f.stream.cancel();
    expect(f.ends).toEqual([{ kind: "cancelled", forwardedMs: 200 }]);
    expect(f.upstream.aborted).toBe(true);
    expect(f.stream.chunk(1, audio())).toBe("ended");
  });
});
