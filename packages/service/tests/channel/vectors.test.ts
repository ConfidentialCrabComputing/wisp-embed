import { lifetimeMs } from "@usewisp/embed-protocol/channelConstants";
import { openResponseFrame } from "@usewisp/embed-protocol/channelFrames";
import { describe, expect, it } from "vitest";
import vectors from "../../../../docs/spec/encrypted-channel-vectors.json" with { type: "json" };
import { fromHex } from "../../../protocol/tests/fixtures/hex.js";
import { createChannelTable } from "../../src/channels.js";
import { createTunnel } from "../../src/tunnel.js";

const { handshake, request, response, rejected } = vectors;
const content = response.frames.map((frame) => frame.content_utf8 ?? "").join("");

function aesKey(hex: string, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", fromHex(hex), "AES-GCM", false, [usage]);
}

async function vectorTunnel() {
  const table = createChannelTable({ maxChannels: 10, lifetimeMs, now: () => 0 });
  table.add(handshake.channel_id_b64u, { clientToEnclave: await aesKey(handshake.k_c2e, "decrypt"), enclaveToClient: await aesKey(handshake.k_e2c, "encrypt") });
  const received: Request[] = [];
  const innerApp = {
    fetch: (inner: Request) => {
      received.push(inner);
      return new Response(content, { headers: { "content-type": "text/event-stream" } });
    },
  };
  const tunnel = createTunnel({ table, innerApp, maxOpenResponses: 10, maxSmallPendingUploads: 1, maxPendingUploads: 10, uploadIdleMs: 30_000, timing: { coalesceMs: 50, keepaliveMs: 15_000 } });
  const post = (hex: string) => tunnel(new Request("http://enclave.test/v1/c/vector", { method: "POST", body: fromHex(hex) }), handshake.channel_id_b64u, () => undefined);
  return { post, received };
}

describe("the specification vectors through the service", () => {
  it("open the request frame to its exact head and body, and seal the answer so the response key opens it in order", async () => {
    const { post, received } = await vectorTunnel();
    const accepted = await post(request.http_body);
    if (!(accepted instanceof Response)) {
      throw new Error(`refused: ${accepted.code}`);
    }
    const head = JSON.parse(request.head_utf8) as { method: string; path: string; headers: Record<string, string> };
    const [inner] = received;
    expect([inner?.method, new URL(inner?.url ?? "http://x").pathname, inner?.headers.get("authorization"), inner?.headers.get("content-type"), await inner?.text()]).toEqual([
      head.method,
      head.path,
      head.headers.authorization,
      head.headers["content-type"],
      request.body_utf8,
    ]);
    const lines = (await accepted.text()).split("\n\n").filter((line) => line.startsWith("data: "));
    const key = await aesKey(handshake.k_e2c, "decrypt");
    const frames = await Promise.all(lines.map((line, seq) => openResponseFrame(key, request.counter, seq, line.slice("data: ".length))));
    expect(frames.map((frame) => frame?.fin)).toEqual([...lines.slice(1).map(() => false), true]);
    expect(frames[0]?.head).toEqual(JSON.parse(response.frames[0]?.head_utf8 ?? "{}"));
    expect(Buffer.concat(frames.map((frame) => frame?.body ?? new Uint8Array(0))).toString("utf8")).toBe(content);
  });

  it("refuse the same frame again and a tampered copy, as the vectors decide", async () => {
    const replay = await vectorTunnel();
    await replay.post(rejected.replayed_frame.http_body);
    expect(await replay.post(rejected.replayed_frame.http_body)).toEqual({ code: rejected.replayed_frame.second });
    const tampered = await vectorTunnel();
    expect(await tampered.post(rejected.tampered_frame.http_body)).toEqual({ code: rejected.tampered_frame.result });
    expect(tampered.received).toEqual([]);
  });
});
