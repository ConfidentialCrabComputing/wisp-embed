import { utf8 } from "@usewisp/embed-protocol/channelBytes";
import { encodeResponsePayload } from "@usewisp/embed-protocol/channelFrames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeClients, embedClient, listed, pinsAnswer, testPins } from "../helpers/embedHarness.js";
import { gate } from "../helpers/channelHarness.js";
import { eventStream, pushStream } from "../helpers/fakeEnclave.js";
import { advance, realTurns } from "../helpers/realTime.js";

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

vi.mock("@usewisp/attestation-schema", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@usewisp/attestation-schema")>();
  return { ...actual, loadDcapVerifyQuote: () => async () => ({ status: "UpToDate" }) };
});

const sseHead = { status: 200, headers: { "content-type": "text/event-stream" } };
const started = 'id: 1\ndata: {"seq":1,"kind":"turn.started","turnID":"t"}\n\n';
const completed = 'id: 2\ndata: {"seq":2,"kind":"turn.completed"}\n\n';

afterEach(() => {
  closeClients();
  vi.useRealTimers();
});

describe("a failed verification", () => {
  it("in the middle of a Conversation fails the pending Contextual Update and stops every request and the renewal, while the Turn in flight finishes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { enclave, pins, client, getSessionToken } = await embedClient();
    const stream = pushStream();
    let finish: () => Promise<void> = async () => undefined;
    enclave.tunnels.push(async (call) => {
      stream.push(await call.event(0, encodeResponsePayload(false, sseHead, utf8(started))));
      finish = async () => {
        stream.push(await call.event(1, encodeResponsePayload(true, undefined, utf8(completed))));
        stream.end();
      };
      return eventStream(stream.stream);
    });
    const conversation = client.openConversation("c");
    const turn = conversation.sendMessage("Hi");
    await vi.waitFor(() => expect(enclave.opened).toHaveLength(1));
    const update = conversation.addContextualUpdate("Selected invoice INV-42").catch((error: unknown) => error);
    vi.setSystemTime(Date.now() + 15 * 60 * 1000);
    pins.answers.push(await pinsAnswer([{ ...(await testPins()), mrtd: "00".repeat(48) }]));
    expect(await client.listConversations().catch((error: unknown) => error)).toMatchObject({ reason: "attestationFailed" });
    expect([client.status, client.getStatus()]).toEqual(["attestationFailed", { state: "attestationFailed" }]);
    await client.capabilities().catch(() => undefined);
    expect(client.getStatus()).toEqual({ state: "attestationFailed" });
    await finish();
    expect(await turn).toEqual({ status: "completed", text: "" });
    expect(client.getStatus()).toEqual({ state: "attestationFailed" });
    expect(await update).toMatchObject({ reason: "attestationFailed" });
    const asked = getSessionToken.mock.calls.length;
    await advance(30 * 60 * 1000);
    expect([getSessionToken.mock.calls.length, client.status]).toEqual([asked, "attestationFailed"]);
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length, pins.requests.length]).toEqual([2, 1, 2]);
  });

  it("is never cleared, by time or anything else, and only a new instance handshakes again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { enclave, pins, client } = await embedClient();
    pins.answers.push(await pinsAnswer([{ ...(await testPins()), appId: "0bad" }]));
    expect(await client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "attestationFailed", endedBy: "transport" });
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    await realTurns(5);
    expect(await client.openConversation("c").sendMessage("Again")).toEqual({ status: "failed", reason: "attestationFailed", endedBy: "transport" });
    await expect(client.listConversations()).rejects.toMatchObject({ reason: "attestationFailed" });
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length, client.status]).toEqual([1, 0, "attestationFailed"]);
    const fresh = await embedClient();
    expect(await listed(fresh.enclave, fresh.client)).toEqual({ conversations: [] });
    expect(fresh.client.status).toBe("active");
  });

  it("is shown in the client's status even when the request that met it was asked not to observe the status", async () => {
    const { pins, client } = await embedClient();
    pins.answers.push(await pinsAnswer([{ ...(await testPins()), appId: "0bad" }]));
    await expect(client.openConversation("c").readHistory(undefined, { observeStatus: false })).rejects.toMatchObject({ reason: "attestationFailed" });
    expect(client.getStatus()).toEqual({ state: "attestationFailed" });
  });

  it("is shown in the client's status when the request that started the handshake was aborted before the verification failed", async () => {
    const { pins, client } = await embedClient();
    const answering = gate();
    const refused = await pinsAnswer([{ ...(await testPins()), appId: "0bad" }]);
    pins.answers.push(async (request) => {
      await answering.opened;
      return refused(request);
    });
    const seen: unknown[] = [];
    client.subscribeStatus(() => seen.push(client.getStatus()));
    const stop = new AbortController();
    const reading = client.openConversation("c").readHistory(stop.signal).catch((error: unknown) => error);
    await vi.waitFor(() => expect(pins.requests).toHaveLength(1));
    stop.abort();
    expect(await reading).toMatchObject({ reason: "aborted" });
    expect(client.getStatus()).not.toEqual({ state: "attestationFailed" });
    answering.open();
    await vi.waitFor(() => expect(client.status).toBe("attestationFailed"));
    expect(client.getStatus()).toEqual({ state: "attestationFailed" });
    expect(seen.at(-1)).toEqual({ state: "attestationFailed" });
  });

  it("is not undone by a response in flight answering tokenExpired: no token is asked for and that request fails for good too", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { enclave, pins, client, getSessionToken } = await embedClient();
    const answering = gate();
    enclave.tunnels.push(async (call) => {
      await answering.opened;
      return eventStream((await call.frames({ status: 401, body: JSON.stringify({ error: "tokenExpired" }) })).join(""));
    });
    const inFlight = client.listConversations().catch((error: unknown) => error);
    await vi.waitFor(() => expect(enclave.opened).toHaveLength(1));
    vi.setSystemTime(Date.now() + 15 * 60 * 1000);
    pins.answers.push(await pinsAnswer([{ ...(await testPins()), mrtd: "00".repeat(48) }]));
    expect(await client.listConversations().catch((error: unknown) => error)).toMatchObject({ reason: "attestationFailed" });
    const asked = getSessionToken.mock.calls.length;
    answering.open();
    expect(await inFlight).toMatchObject({ reason: "attestationFailed" });
    expect([getSessionToken.mock.calls.length, enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual([asked, 2, 1]);
  });
});
