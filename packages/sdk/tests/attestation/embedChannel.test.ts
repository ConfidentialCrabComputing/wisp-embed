import { randomBytes } from "@usewisp/embed-protocol/channelBytes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signedPins, pinsDocument } from "../helpers/attestation.js";
import { closeClients, embedClient, listing, pinsAnswer, testPins } from "../helpers/embedHarness.js";
import { jsonResponse } from "../helpers/fakeEnclave.js";
import { otherPrivateKey } from "../helpers/trustRoots.js";

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

vi.mock("@usewisp/attestation-schema", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@usewisp/attestation-schema")>();
  return { ...actual, loadDcapVerifyQuote: () => async () => ({ status: "UpToDate" }) };
});

const attestationFailed = { status: "failed", reason: "attestationFailed", endedBy: "transport" };

afterEach(() => {
  closeClients();
  vi.useRealTimers();
});

describe("the built-in verification of the browser client", () => {
  it("verifies the enclave against the Embed pins and completes a sealed round trip, the pins fetched without cache", async () => {
    const { enclave, pins, client } = await embedClient();
    listing(enclave);
    expect(await client.listConversations()).toEqual({ conversations: [] });
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length, client.status]).toEqual([1, 1, "active"]);
    expect(pins.requests.map(({ init }) => [init?.cache, init?.credentials, init?.referrerPolicy])).toEqual([["no-store", "omit", "no-referrer"]]);
  });

  it("refuses, before any message leaves, another identity, pins signed by a key other than the Embed key, another key hash or a stale nonce", async () => {
    const pinned = await testPins();
    const cases = [
      { pins: await pinsAnswer([{ ...pinned, mrtd: "00".repeat(48) }]) },
      { pins: async () => new Response(await signedPins(pinsDocument([pinned]), otherPrivateKey)) },
      { quote: { keyHash: randomBytes(32) } },
      { quote: { nonce: randomBytes(32) } },
    ];
    for (const failing of cases) {
      const { enclave, pins, client } = await embedClient();
      if (failing.pins) {
        pins.answers.push(failing.pins);
      }
      enclave.handshakes.push(async (handshake) => jsonResponse(await handshake.answer(failing.quote)));
      expect(await client.openConversation("c").sendMessage("Hi")).toEqual(attestationFailed);
      expect(await client.openConversation("c").sendMessage("Again")).toEqual(attestationFailed);
      expect([enclave.handshakeCount(), enclave.tunnelRequests().length, client.status]).toEqual([1, 0, "attestationFailed"]);
    }
    const fresh = await embedClient();
    listing(fresh.enclave);
    expect(await fresh.client.listConversations()).toEqual({ conversations: [] });
  });

  it("fetches the pins anew for every handshake, so a second handshake verifies against the newly published pins", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { enclave, pins, client } = await embedClient();
    listing(enclave);
    await client.listConversations();
    pins.answers.push(await pinsAnswer([{ ...(await testPins()), imageDigest: "ef".repeat(32) }]));
    vi.setSystemTime(Date.now() + 15 * 60 * 1000);
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "attestationFailed" });
    expect([enclave.handshakeCount(), pins.requests.length]).toEqual([2, 2]);
  });

  it("asks for no pins after a non-200 answer or a 200 that fails check 1, and tries again after the former", async () => {
    const gateway = await embedClient();
    gateway.enclave.handshakes.push(() => new Response("<html>Forbidden</html>", { status: 403, headers: { "content-type": "text/html" } }));
    expect(await gateway.client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "channelFailed", endedBy: "transport" });
    expect(gateway.pins.requests).toHaveLength(0);
    listing(gateway.enclave);
    expect(await gateway.client.listConversations()).toEqual({ conversations: [] });
    expect([gateway.enclave.handshakeCount(), gateway.pins.requests.length]).toEqual([2, 1]);
    for (const answer of [() => new Response("<html>portal</html>"), async () => jsonResponse({ v: 1, quote: "" })]) {
      const portal = await embedClient();
      portal.enclave.handshakes.push(answer);
      expect(await portal.client.openConversation("c").sendMessage("Hi")).toEqual(attestationFailed);
      expect([portal.pins.requests.length, portal.client.status]).toEqual([0, "attestationFailed"]);
    }
  });

  it("keeps the retry time a 200 gave through a later pins failure, and makes no handshake before it", async () => {
    const { enclave, pins, client } = await embedClient();
    enclave.handshakes.push(async (handshake) => jsonResponse(await handshake.answer(), 200, { "retry-after": "30" }));
    pins.answers.push(() => new Response("unavailable", { status: 503 }));
    const before = Date.now();
    const first = await client.openConversation("c").sendMessage("Hi");
    expect(first).toMatchObject({ status: "failed", reason: "channelFailed", endedBy: "transport", retryAt: expect.any(String) });
    const wait = Date.parse((first as { retryAt: string }).retryAt) - before;
    expect([wait >= 30_000, wait <= 31_000]).toEqual([true, true]);
    expect(await client.openConversation("c").sendMessage("Again")).toEqual(first);
    expect([enclave.handshakeCount(), pins.requests.length]).toEqual([1, 1]);
  });
});
