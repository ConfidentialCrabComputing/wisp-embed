import { randomBytes, utf8 } from "@usewisp/embed-protocol/channelBytes";
import { lifetimeMs } from "@usewisp/embed-protocol/channelConstants";
import { encodeRequestPayload, sealRequest } from "@usewisp/embed-protocol/channelFrames";
import { deriveChannelKeys, generateChannelKeyPair, importPeerKey } from "@usewisp/embed-protocol/channelKeys";
import type { ChannelKeys } from "@usewisp/embed-protocol/channelKeys";
import { describe, expect, it } from "vitest";
import { declaredTooLarge, readBounded } from "../../src/boundedBody.js";
import { defaultPumpTiming } from "../../src/channelRoutes.js";
import { createChannelTable } from "../../src/channels.js";
import { createTunnel } from "../../src/tunnel.js";

function chunks(parts: number[], onCancel: () => void = () => undefined): ReadableStream<Uint8Array> {
  const queue = [...parts];
  return new ReadableStream<Uint8Array>({
    pull: (controller) => {
      const next = queue.shift();
      if (next === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(next));
    },
    cancel: onCancel,
  });
}

async function keyPairs(): Promise<{ client: ChannelKeys; enclave: ChannelKeys }> {
  const client = await generateChannelKeyPair();
  const enclave = await generateChannelKeyPair();
  const context = { nonce: randomBytes(32), channelID: randomBytes(16), clientKey: client.publicKey, enclaveKey: enclave.publicKey };
  const [enclavePeer, clientPeer] = await Promise.all([importPeerKey(enclave.publicKey), importPeerKey(client.publicKey)]);
  if (!enclavePeer || !clientPeer) {
    throw new Error("A generated key does not import");
  }
  return { client: await deriveChannelKeys(client.privateKey, enclavePeer, context, "client"), enclave: await deriveChannelKeys(enclave.privateKey, clientPeer, context, "enclave") };
}

function broken(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({ pull: (controller) => controller.error(new Error("The connection broke")) });
}

describe("the tunnel body", () => {
  it("reads a body up to the limit and stops reading past it", async () => {
    expect(await readBounded(chunks([3, 4, 3]), 10)).toEqual(new Uint8Array(10));
    let cancelled = false;
    expect(await readBounded(chunks([6, 6, 6], () => (cancelled = true)), 10)).toBe("tooLarge");
    expect(cancelled).toBe(true);
    expect(await readBounded(null, 10)).toEqual(new Uint8Array(0));
    expect(await readBounded(broken(), 10)).toBe("unreadable");
  });

  it("gives up a body on which no chunk arrived in time, and stops reading it", async () => {
    let cancelled = false;
    const silent = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new Uint8Array(3)),
      cancel: () => {
        cancelled = true;
      },
    });
    expect([await readBounded(silent, 10, 20), cancelled]).toEqual(["unreadable", true]);
  });

  it("answers busy while maxPendingUploads bodies are being read, and frees the slot once one is given up", async () => {
    const table = createChannelTable({ maxChannels: 1, lifetimeMs, now: () => 0 });
    table.add("channel", {} as ChannelKeys);
    const tunnel = createTunnel({ table, innerApp: { fetch: () => new Response(null) }, maxOpenResponses: 1, maxPendingUploads: 1, maxSmallPendingUploads: 1, uploadIdleMs: 50, timing: defaultPumpTiming });
    const upload = (body: ReadableStream<Uint8Array>) => tunnel(new Request("http://enclave/v1/c/channel", { method: "POST", body, duplex: "half" } as RequestInit), "channel", () => undefined);
    const stalled = upload(new ReadableStream<Uint8Array>());
    expect(await upload(chunks([4]))).toEqual({ code: "busy", retryAfter: "1" });
    expect(await stalled).toEqual({ code: "bad_frame" });
    expect(await upload(chunks([4]))).toEqual({ code: "bad_frame" });
  });

  it("reads bodies that declare at most 64 KiB in places of their own, so they never wait behind large ones", async () => {
    const table = createChannelTable({ maxChannels: 1, lifetimeMs, now: () => 0 });
    table.add("channel", {} as ChannelKeys);
    const tunnel = createTunnel({ table, innerApp: { fetch: () => new Response(null) }, maxOpenResponses: 1, maxPendingUploads: 1, maxSmallPendingUploads: 1, uploadIdleMs: 50, timing: defaultPumpTiming });
    const upload = (body: ReadableStream<Uint8Array>, length?: number) => {
      const headers: Record<string, string> = {};
      if (length !== undefined) {
        headers["content-length"] = String(length);
      }
      return tunnel(new Request("http://enclave/v1/c/channel", { method: "POST", body, headers, duplex: "half" } as RequestInit), "channel", () => undefined);
    };
    const large = upload(new ReadableStream<Uint8Array>());
    const small = upload(new ReadableStream<Uint8Array>(), 65_536);
    expect(await upload(chunks([4]), 4)).toEqual({ code: "busy", retryAfter: "1" });
    expect(await upload(chunks([4]), 65_537)).toEqual({ code: "busy", retryAfter: "1" });
    expect([await large, await small]).toEqual([{ code: "bad_frame" }, { code: "bad_frame" }]);
    expect(await upload(chunks([40_000, 40_000]), 4)).toEqual({ code: "too_large" });
  });

  it("judges only a declared length made of digits", () => {
    expect([declaredTooLarge("11", 10), declaredTooLarge("10", 10), declaredTooLarge(undefined, 10), declaredTooLarge("1e3", 10), declaredTooLarge("-1", 10)]).toEqual([true, false, false, false, false]);
  });

  it("answers bad_frame when the tunnel body breaks off", async () => {
    const table = createChannelTable({ maxChannels: 1, lifetimeMs, now: () => 0 });
    table.add("channel", {} as ChannelKeys);
    const tunnel = createTunnel({ table, innerApp: { fetch: () => new Response(null) }, maxOpenResponses: 1, maxPendingUploads: 1, maxSmallPendingUploads: 1, uploadIdleMs: 30_000, timing: defaultPumpTiming });
    const outer = new Request("http://enclave/v1/c/channel", { method: "POST", body: broken(), duplex: "half" } as RequestInit);
    expect(await tunnel(outer, "channel", () => undefined)).toEqual({ code: "bad_frame" });
  });

  it("records a counter once when two copies pass the first window check together", async () => {
    const keys = await keyPairs();
    const table = createChannelTable({ maxChannels: 1, lifetimeMs, now: () => 0 });
    table.add("channel", keys.enclave);
    let calls = 0;
    const tunnel = createTunnel({
      table,
      innerApp: {
        fetch: () => {
          calls += 1;
          return new Response(null, { status: 204 });
        },
      },
      maxOpenResponses: 2,
      maxPendingUploads: 2,
      maxSmallPendingUploads: 2,
      uploadIdleMs: 30_000,
      timing: defaultPumpTiming,
    });
    const frame = await sealRequest(keys.client.clientToEnclave, 9, encodeRequestPayload({ method: "POST", path: "/once", headers: {} }, utf8("body")));
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const outers = [0, 1].map(() => {
      const body = new ReadableStream<Uint8Array>({ start: (controller) => void controllers.push(controller) });
      return new Request("http://enclave/v1/c/channel", { method: "POST", body, duplex: "half" } as RequestInit);
    });
    const results = outers.map((outer) => tunnel(outer, "channel", () => undefined));
    await new Promise((resolve) => setTimeout(resolve, 10));
    for (const controller of controllers) {
      controller.enqueue(frame);
      controller.close();
    }
    const outcomes = await Promise.all(results);
    const answered = outcomes.filter((outcome) => outcome instanceof Response);
    expect(answered).toHaveLength(1);
    expect(outcomes.filter((outcome) => !(outcome instanceof Response))).toEqual([{ code: "counter_replayed" }]);
    await answered[0]?.text();
    expect(calls).toBe(1);
  });
});
