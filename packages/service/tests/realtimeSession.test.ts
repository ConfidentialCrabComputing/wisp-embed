import { readSSE } from "@usewisp/embed-protocol/sse";
import { describe, expect, it } from "vitest";
import type { DictationLedger } from "../src/realtimeLedger.js";
import type { RealtimeOutcome, RealtimeUpstream } from "../src/realtimeProxy.js";
import { startRealtimeSession } from "../src/realtimeSession.js";
import type { SessionEnd } from "../src/realtimeSession.js";

interface Fixture {
  clock: { at: number };
  writes: number[];
  reserved: number[];
  ends: SessionEnd[];
  upstream: { committed: boolean; aborted: boolean; answer: (outcome: RealtimeOutcome) => void; holdWrites: boolean; failWrites: boolean };
  ledger: { fail: boolean; closed: number[] };
  session: ReturnType<typeof startRealtimeSession>;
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
  const ends: SessionEnd[] = [];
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
  const ledgerState = { fail: false, closed: [] as number[] };
  const ledger: DictationLedger = {
    reserve: (throughMs) => {
      if (ledgerState.fail) {
        return Promise.reject(new Error("ledger down"));
      }
      reserved.push(throughMs);
      return Promise.resolve();
    },
    forwarded: () => undefined,
    close: (forwardedMs) => {
      ledgerState.closed.push(forwardedMs);
      return Promise.resolve();
    },
  };
  const session = startRealtimeSession({ upstream, ledger, language: "fr", roomBytes, now: () => clock.at, onEnd: (end) => ends.push(end) });
  return { clock, writes, reserved, ends, upstream: upstreamState, ledger: ledgerState, session };
}

async function events(f: Fixture): Promise<unknown[]> {
  f.session.events.close();
  const response = f.session.events.stream(0);
  const seen: unknown[] = [];
  const reader = readSSE(response.body as ReadableStream<Uint8Array>);
  const timer = setTimeout(() => f.session.events.close(), 200);
  for await (const event of reader) {
    seen.push(JSON.parse(event.data));
  }
  clearTimeout(timer);
  return seen;
}

async function steadyChunks(f: Fixture, from: number, count: number): Promise<void> {
  for (let index = from; index < from + count; index += 1) {
    f.session.chunk(index, audio());
    f.clock.at += 200;
    f.session.tick();
    await settle();
  }
}

describe("a realtime dictation session", () => {
  it("forwards chunks in index order, drops a repeated one, and reserves every whole second waiting before forwarding", async () => {
    const f = fixture();
    expect(f.session.chunk(1, audio())).toBe("ok");
    expect(f.session.chunk(0, audio())).toBe("ok");
    expect(f.session.chunk(0, audio())).toBe("ok");
    await settle();
    expect(f.writes).toEqual([6_400, 6_400]);
    expect(f.reserved).toEqual([1_000]);
    await steadyChunks(f, 2, 4);
    expect(f.writes).toHaveLength(6);
    expect(f.reserved).toEqual([1_000, 2_000]);
  });

  it.each<[string, (f: Fixture) => void, string]>([
    ["a chunk of another size", (f) => f.session.chunk(0, audio(6_398)), "invalidChunk"],
    ["a chunk more than 32 indexes ahead", (f) => f.session.chunk(33, audio()), "chunkTooFarAhead"],
    [
      "no audio 5 seconds after acceptance",
      (f) => {
        f.clock.at = 5_000;
        f.session.tick();
      },
      "noAudio",
    ],
    [
      "a gap unfilled after 5 seconds",
      (f) => {
        f.session.chunk(0, audio());
        f.session.chunk(2, audio());
        f.clock.at = 4_999;
        f.session.tick();
        f.clock.at = 5_000;
        f.session.tick();
      },
      "gapNotFilled",
    ],
    [
      "no new chunk for 15 seconds, a repeated one included",
      (f) => {
        f.session.chunk(0, audio());
        f.clock.at = 10_000;
        f.session.chunk(0, audio());
        f.clock.at = 15_001;
        f.session.tick();
      },
      "noChunk",
    ],
  ])("ends as a failure on %s", async (_label, act, reason) => {
    const f = fixture();
    act(f);
    await settle();
    expect(f.ends).toEqual([{ kind: "failed", forwardedMs: expect.any(Number) }]);
    expect(f.upstream.aborted).toBe(true);
    expect(await events(f)).toEqual([{ type: "failed", id: 1, reason }]);
  });

  it("commits once every chunk up to the stop is forwarded, and gives the done text as the final text", async () => {
    const f = fixture();
    await steadyChunks(f, 0, 3);
    f.session.delta("Bonjour");
    expect(f.session.stop(2)).toBe("ok");
    expect(f.session.stop(2)).toBe("ok");
    expect(f.session.stop(3)).toBe("invalidStop");
    await settle();
    expect(f.upstream.committed).toBe(true);
    f.upstream.answer({ kind: "done", text: "Bonjour." });
    await settle();
    expect(f.ends).toEqual([{ kind: "final", forwardedMs: 600 }]);
    expect(await events(f)).toEqual([
      { type: "commit", id: 2 },
      { type: "final", id: 3, text: "Bonjour.", confirmed: true },
    ]);
  });

  it("waits for missing chunks below the stop and fails when they do not come within 5 seconds", async () => {
    const f = fixture();
    f.session.chunk(0, audio());
    f.session.stop(2);
    await settle();
    expect(f.upstream.committed).toBe(false);
    f.session.chunk(1, audio());
    f.clock.at = 5_000;
    f.session.tick();
    expect(f.ends[0]?.kind).toBe("failed");
  });

  it("refuses a stop more than 15 seconds after the last new chunk, or below a chunk received", async () => {
    const late = fixture();
    late.session.chunk(0, audio());
    late.clock.at = 15_001;
    expect(late.session.stop(0)).toBe("ended");
    const below = fixture();
    below.session.chunk(0, audio());
    below.session.chunk(1, audio());
    expect(below.session.stop(0)).toBe("invalidStop");
  });

  it("fails on a done answer before the commit or a failed one", async () => {
    const early = fixture();
    early.session.chunk(0, audio());
    early.upstream.answer({ kind: "done", text: "x" });
    await settle();
    expect(await events(early)).toEqual([{ type: "failed", id: 1, reason: "providerFailed" }]);
  });

  it("sends an idle event when 20 seconds of audio forwarded at least 15 seconds ago brought no new text, then fails without a stop within 20 seconds", async () => {
    const f = fixture();
    await steadyChunks(f, 0, 2);
    f.session.delta("Bonjour");
    await steadyChunks(f, 2, 173);
    expect(f.clock.at).toBe(35_000);
    expect(await events(f)).toEqual([{ type: "partial", id: 1, offset: 0, text: "Bonjour" }]);
    await steadyChunks(f, 175, 2);
    expect(await events(f)).toEqual([
      { type: "partial", id: 1, offset: 0, text: "Bonjour" },
      { type: "idle", id: 2 },
    ]);
    f.clock.at += 20_000;
    f.session.tick();
    expect(f.ends[0]?.kind).toBe("failed");
  });

  it("sends a limit event near the room and cuts the final text at a word boundary, not confirmed", async () => {
    const f = fixture(2_048);
    await steadyChunks(f, 0, 1);
    f.session.delta("mot ".repeat(300));
    expect(await events(f)).toMatchObject([{ type: "partial" }, { type: "limit", id: 2 }]);
    f.session.stop(0);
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
    f.session.chunk(0, audio());
    await settle();
    expect(await events(f)).toEqual([{ type: "failed", id: 1, reason }]);
  });

  it("fails when audio waits more than 10 seconds to be forwarded or more than 30 seconds of it is held", async () => {
    const stalled = fixture();
    stalled.upstream.holdWrites = true;
    stalled.session.chunk(0, audio());
    stalled.session.chunk(1, audio());
    await settle();
    stalled.clock.at = 10_001;
    stalled.session.tick();
    expect(await events(stalled)).toEqual([{ type: "failed", id: 1, reason: "forwardingStalled" }]);
    const full = fixture();
    full.upstream.holdWrites = true;
    for (let index = 0; index <= 150; index += 1) {
      full.session.chunk(index, audio());
    }
    await settle();
    expect(await events(full)).toEqual([{ type: "failed", id: 1, reason: "heldAudioFull" }]);
  });

  it("ends without an event when cancelled", async () => {
    const f = fixture();
    f.session.chunk(0, audio());
    await settle();
    f.session.cancel();
    expect(f.ends).toEqual([{ kind: "cancelled", forwardedMs: 200 }]);
    expect(f.upstream.aborted).toBe(true);
    expect(f.session.chunk(1, audio())).toBe("ended");
  });
});
