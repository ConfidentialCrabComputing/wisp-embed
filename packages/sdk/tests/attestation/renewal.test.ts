import { afterEach, describe, expect, it, vi } from "vitest";
import { closeClients, embedClient, listed, pinsAnswer, testPins } from "../helpers/embedHarness.js";
import { channelError, eventStream, jsonResponse } from "../helpers/fakeEnclave.js";
import type { FakeEnclave } from "../helpers/fakeEnclave.js";
import { advance, realTurns } from "../helpers/realTime.js";

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

vi.mock("@confidentialcrabcomputing/attestation-schema", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@confidentialcrabcomputing/attestation-schema")>();
  return { ...actual, loadDcapVerifyQuote: () => async () => ({ status: "UpToDate" }) };
});

const empty = { conversations: [] };

afterEach(() => {
  closeClients();
  vi.useRealTimers();
});

function tokens(expiresIn: number) {
  let issued = 0;
  return vi.fn(async () => {
    issued += 1;
    return { token: `wst_${issued}`, expiresIn };
  });
}

function channelsUsed(enclave: FakeEnclave): string[] {
  return enclave.opened.map((opened) => opened.channelID);
}

describe("a Session Token renewal", () => {
  it("makes the next request open a fresh channel first, and no handshake happens without a request", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { enclave, client, getSessionToken } = await embedClient(tokens(900));
    expect(await listed(enclave, client)).toEqual(empty);
    await advance(13 * 60 * 1000);
    expect([getSessionToken.mock.calls.length, enclave.handshakeCount()]).toEqual([2, 1]);
    expect(await listed(enclave, client)).toEqual(empty);
    const [first, second] = channelsUsed(enclave);
    expect([enclave.handshakeCount(), first === second]).toEqual([2, false]);
  });

  it("after tokenExpired opens a fresh channel before the retry", async () => {
    const { enclave, client } = await embedClient(tokens(900));
    enclave.tunnels.push(async (call) => eventStream((await call.frames({ status: 401, body: JSON.stringify({ error: "tokenExpired" }) })).join("")));
    expect(await listed(enclave, client)).toEqual(empty);
    const [first, retried] = channelsUsed(enclave);
    expect([enclave.handshakeCount(), first === retried]).toEqual([2, false]);
  });

  it("during verification leaves that handshake unused: every waiter goes through a new one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { enclave, pins, client, getSessionToken } = await embedClient(tokens(121));
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const answer = await pinsAnswer([await testPins()]);
    pins.answers.push(async (request) => {
      await held;
      return answer(request);
    });
    const waiters = [listed(enclave, client), listed(enclave, client)];
    await advance(1_000);
    expect(getSessionToken.mock.calls.length).toBe(2);
    release();
    await realTurns(50);
    expect(await Promise.all(waiters)).toEqual([empty, empty]);
    expect(enclave.handshakeCount()).toBe(2);
    expect(new Set(channelsUsed(enclave)).size).toBe(1);
  });

  it("whose new handshake does not complete fails the request without the old channel, and the next request opens one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { enclave, client } = await embedClient(tokens(3600));
    expect(await listed(enclave, client)).toEqual(empty);
    vi.setSystemTime(Date.now() + 15 * 60 * 1000);
    enclave.handshakes.push(() => channelError("attestation_unavailable"));
    expect(await client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "channelFailed" });
    expect(enclave.tunnelRequests()).toHaveLength(1);
    enclave.handshakes.push(async (handshake) => {
      await realTurns(1);
      return jsonResponse(await handshake.answer());
    });
    expect(await listed(enclave, client)).toEqual(empty);
    expect([enclave.handshakeCount(), new Set(channelsUsed(enclave)).size]).toEqual([3, 2]);
  });
});
