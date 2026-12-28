import { describe, expect, it } from "vitest";
import { maxRequestPlaintext } from "@usewisp/embed-protocol/channelConstants";
import { call, echoed, setup } from "../helpers/channelHarness.js";
import { channelError } from "../helpers/fakeEnclave.js";

function binder(seen: string[]) {
  return async (channelID: string) => {
    seen.push(channelID);
    return { "X-Bound": `to ${channelID}` };
  };
}

describe("a request bound to its channel", () => {
  it("seals the headers bound to the channel it is sent on, lower-cased beside its own", async () => {
    const { enclave, channel } = setup();
    const seen: string[] = [];
    const answer = await echoed(await channel.request(call("POST", "/v1/items", { headers: { Accept: "application/json" }, bind: binder(seen) })));
    expect(seen).toEqual([enclave.opened[0]?.channelID]);
    expect(answer.headers).toEqual({ accept: "application/json", "x-bound": `to ${seen[0] ?? ""}` });
  });

  it("is bound again to the new channel when it is resent there", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(() => channelError("unknown_channel"));
    const seen: string[] = [];
    const answer = await echoed(await channel.request(call("GET", "/v1/items", { bind: binder(seen) })));
    expect(seen).toHaveLength(2);
    expect(new Set(seen).size).toBe(2);
    expect(answer.headers["x-bound"]).toBe(`to ${seen[1] ?? ""}`);
  });

  it("is channelFailed when binding fails, and releases its lease, so the channel goes on serving", async () => {
    const { enclave, channel } = setup();
    const failing = () => Promise.reject(new Error("no key"));
    expect(await channel.request(call("POST", "/v1/items", { bind: failing }))).toEqual({ failure: "channelFailed" });
    await echoed(await channel.request(call("POST")));
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual([1, 1]);
  });

  it("ends with its signal while binding stalls, and the channel goes on serving", async () => {
    const { enclave, channel } = setup();
    const stop = new AbortController();
    const stalled = () => new Promise<Record<string, string>>(() => undefined);
    const request = channel.request(call("POST", "/v1/items", { bind: stalled, signal: stop.signal }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    stop.abort(new Error("stopped"));
    await expect(request).rejects.toThrow("stopped");
    await echoed(await channel.request(call("POST")));
    expect([enclave.handshakeCount(), enclave.tunnelRequests().length]).toEqual([1, 1]);
  });

  it("is too large when its bound headers take it past the limit", async () => {
    const { enclave, channel } = setup();
    const body = new Uint8Array(maxRequestPlaintext / 2);
    const bloated = async () => ({ "x-bound": "x".repeat(maxRequestPlaintext / 2) });
    expect(await channel.request(call("POST", "/v1/items", { body, bind: bloated }))).toEqual({ failure: "tooLarge" });
    expect(enclave.tunnelRequests()).toHaveLength(0);
  });
});
