import { describe, expect, it } from "vitest";
import { StreamBroken } from "../../src/channelFailure.js";
import { eventStream } from "../helpers/fakeEnclave.js";
import { call, setup } from "../helpers/channelHarness.js";

describe("a streamed body that breaks", () => {
  it("still gives the bytes that arrived before the break, read after it, then the typed error", async () => {
    const { enclave, channel } = setup();
    enclave.tunnels.push(async (tunnel) => eventStream((await tunnel.frames({ headers: { "content-type": "text/event-stream" }, body: "abc" }, 1)).slice(0, 2).join("")));
    const answer = await channel.request(call("POST"));
    if (!(answer instanceof Response) || !answer.body) {
      throw new Error("expected a streamed response");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    const reader = answer.body.getReader();
    const received: string[] = [];
    let failure: unknown;
    try {
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        received.push(new TextDecoder().decode(next.value));
      }
    } catch (error) {
      failure = error;
    }
    expect([received.join(""), failure instanceof StreamBroken]).toEqual(["ab", true]);
  });
});
