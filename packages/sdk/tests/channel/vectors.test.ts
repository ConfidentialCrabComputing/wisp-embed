import { describe, expect, it } from "vitest";
import vectors from "../../../../docs/spec/encrypted-channel-vectors.json" with { type: "json" };
import { fromHex, toHex } from "../../../protocol/tests/fixtures/hex.js";
import { sendTunnel } from "../../src/tunnelRequest.js";

function aesKey(hex: string, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", fromHex(hex), "AES-GCM", false, [usage]);
}

describe("the specification vectors through the SDK", () => {
  it("seal the request to its exact HTTP body and open the response stream to its exact head and content", async () => {
    const { handshake, request, response } = vectors;
    const sent: { url: string; body: string }[] = [];
    const settings = {
      origin: "https://embed.example",
      now: () => 0,
      fetch: async (url: string, init: RequestInit) => {
        sent.push({ url, body: toHex(init.body as Uint8Array) });
        return new Response(response.frames.map((frame) => frame.sse).join(""), { headers: { "content-type": "text/event-stream" } });
      },
    };
    let released = 0;
    const keys = { clientToEnclave: await aesKey(handshake.k_c2e, "encrypt"), enclaveToClient: await aesKey(handshake.k_e2c, "decrypt") };
    const lease = { channelID: handshake.channel_id_b64u, counter: request.counter, keys, release: () => (released += 1), usable: () => true };
    const answer = await sendTunnel(settings, lease, fromHex(request.payload), new AbortController().signal);
    expect(sent).toEqual([{ url: `https://embed.example/v1/c/${handshake.channel_id_b64u}`, body: request.http_body }]);
    if (!(answer instanceof Response)) {
      throw new Error("expected the inner response");
    }
    expect([answer.status, Object.fromEntries(answer.headers)]).toEqual([200, JSON.parse(response.frames[0]?.head_utf8 ?? "{}").headers]);
    expect(await answer.text()).toBe(response.frames.map((frame) => frame.content_utf8 ?? "").join(""));
    expect(released).toBe(1);
  });
});
