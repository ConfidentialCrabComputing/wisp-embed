import { afterEach, describe, expect, it, vi } from "vitest";
import { closeClients, embedClient, listed, pinsAnswer, testPins } from "../helpers/embedHarness.js";
import { hang, jsonResponse } from "../helpers/fakeEnclave.js";
import { advance, realTurns } from "../helpers/realTime.js";

const library = vi.hoisted(() => ({ quoteCheck: async (_signal?: AbortSignal): Promise<{ status: string }> => ({ status: "UpToDate" }), verified: 0, pinsChecked: 0 }));

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

vi.mock("@confidentialcrabcomputing/attestation-schema", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@confidentialcrabcomputing/attestation-schema")>();
  return {
    ...actual,
    loadDcapVerifyQuote: () => (_quote: Uint8Array, signal?: AbortSignal) => library.quoteCheck(signal),
    verifySignedExpectedDocument: (...args: Parameters<typeof actual.verifySignedExpectedDocument>) => {
      library.pinsChecked += 1;
      return actual.verifySignedExpectedDocument(...args);
    },
    verifyAttestation: (...args: Parameters<typeof actual.verifyAttestation>) => {
      library.verified += 1;
      return actual.verifyAttestation(...args);
    },
  };
});

const channelFailed = { status: "failed", reason: "channelFailed" };
const empty = { conversations: [] };

afterEach(() => {
  closeClients();
  vi.useRealTimers();
  library.quoteCheck = async () => ({ status: "UpToDate" });
  library.verified = 0;
  library.pinsChecked = 0;
});

function clock(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
}

function sleep(milliseconds: number): void {
  vi.setSystemTime(Date.now() + milliseconds);
}

describe("HANDSHAKE_WAIT with the built-in verification", () => {
  it("discards valid pins completing after it without verifying, whether the answer or the pins took the time, and the next request handshakes", async () => {
    clock();
    const valid = await pinsAnswer([await testPins()]);
    for (const [answerMs, pinsMs] of [
      [20_000, 10_001],
      [0, 30_001],
    ]) {
      const { enclave, pins, client } = await embedClient();
      enclave.handshakes.push(async (handshake) => {
        sleep(answerMs ?? 0);
        return jsonResponse(await handshake.answer());
      });
      let started: () => void = () => undefined;
      const quoteCheckStarted = new Promise<void>((resolve) => (started = resolve));
      library.quoteCheck = async () => {
        started();
        return { status: "UpToDate" };
      };
      pins.answers.push(async (request) => {
        await quoteCheckStarted;
        sleep(pinsMs ?? 0);
        return valid(request);
      });
      expect(await client.openConversation("c").sendMessage("Hi")).toEqual(channelFailed);
      expect([library.pinsChecked, library.verified]).toEqual([0, 0]);
      expect(await listed(enclave, client)).toEqual(empty);
      expect([enclave.handshakeCount(), library.pinsChecked, library.verified]).toEqual([2, 1, 1]);
      library.verified = 0;
      library.pinsChecked = 0;
    }
  });

  it("starts no pins fetch for an answer that passed check 1 already past it, and accepts one at exactly its end", async () => {
    clock();
    const late = await embedClient();
    late.enclave.handshakes.push(async (handshake) => {
      sleep(30_001);
      return jsonResponse(await handshake.answer());
    });
    expect(await late.client.openConversation("c").sendMessage("Hi")).toEqual(channelFailed);
    expect(late.pins.requests).toHaveLength(0);
    const boundary = await embedClient();
    const valid = await pinsAnswer([await testPins()]);
    boundary.pins.answers.push(async (request) => {
      sleep(30_000);
      return valid(request);
    });
    expect(await listed(boundary.enclave, boundary.client)).toEqual(empty);
    expect(library.verified).toBe(1);
  });

  it("settles every waiter as channelFailed when the answer is not read in full or the pins never arrive, and asks for nothing more", async () => {
    clock();
    const silent = await embedClient();
    silent.enclave.handshakes.push(() => new Response(new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode('{"v":')) })));
    const waiters = [silent.client.openConversation("c").sendMessage("a"), silent.client.openConversation("d").sendMessage("b")];
    await advance(30_000);
    expect(await Promise.all(waiters)).toEqual([channelFailed, channelFailed]);
    expect(silent.pins.requests).toHaveLength(0);
    const stalled = await embedClient();
    stalled.pins.answers.push((request) => hang(request.init?.signal ?? new AbortController().signal));
    const waiting = stalled.client.openConversation("c").sendMessage("a");
    await advance(30_000);
    expect(await waiting).toEqual(channelFailed);
    expect(stalled.pins.requests[0]?.init?.signal?.aborted).toBe(true);
    expect(await listed(stalled.enclave, stalled.client)).toEqual(empty);
    expect(stalled.enclave.handshakeCount()).toBe(2);
  });

  it("aborts a quote check still pending at the deadline, ignores its late result and starts no verification step after it", async () => {
    clock();
    let release: (value: { status: string }) => void = () => undefined;
    let checkSignal: AbortSignal | undefined;
    library.quoteCheck = (signal) => {
      checkSignal = signal;
      return new Promise((resolve) => (release = resolve));
    };
    const { enclave, client } = await embedClient();
    const waiting = client.openConversation("c").sendMessage("a");
    await advance(30_000);
    expect(await waiting).toEqual(channelFailed);
    expect(checkSignal?.aborted).toBe(true);
    release({ status: "UpToDate" });
    await realTurns(20);
    expect([library.verified, client.status]).toEqual([0, "active"]);
    library.quoteCheck = async () => ({ status: "UpToDate" });
    expect(await listed(enclave, client)).toEqual(empty);
    expect([enclave.handshakeCount(), library.verified]).toEqual([2, 1]);
  });

  it("catches a sleep after the pins arrived before accepting the verification, and a timer after success changes nothing", async () => {
    clock();
    library.quoteCheck = async () => {
      sleep(30_001);
      return { status: "UpToDate" };
    };
    const asleep = await embedClient();
    expect(await asleep.client.openConversation("c").sendMessage("Hi")).toEqual(channelFailed);
    expect(library.verified).toBe(0);
    library.quoteCheck = async () => ({ status: "UpToDate" });
    const awake = await embedClient();
    expect(await listed(awake.enclave, awake.client)).toEqual(empty);
    await advance(31_000);
    expect(await listed(awake.enclave, awake.client)).toEqual(empty);
    expect(awake.enclave.handshakeCount()).toBe(1);
  });
});
