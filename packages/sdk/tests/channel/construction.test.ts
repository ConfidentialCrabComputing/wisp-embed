import { describe, expect, it, vi } from "vitest";
import vectors from "../../../../docs/spec/encrypted-channel-vectors.json" with { type: "json" };
import { fromUTF8, utf8 } from "@usewisp/embed-protocol/channelBytes";
import { createChannel } from "../../src/channel.js";
import type { ChannelOptions } from "../../src/channel.js";
import { handshakeBody } from "../../src/channelHandshake.js";
import { call, channelFor, echoed, setup } from "../helpers/channelHarness.js";
import { fakeEnclave } from "../helpers/fakeEnclave.js";

const offRefused = /Verification can be turned off only/;
const urlRefused = /The service URL must be/;

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}

function create(serviceURL: string, verification: ChannelOptions["verification"]) {
  return () => createChannel({ serviceURL, verification }).close();
}

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  return haystack.some((_, start) => needle.every((byte, offset) => haystack[start + offset] === byte));
}

describe("verification off", () => {
  it("is accepted in Node only when the service URL's parsed hostname is exactly localhost, 127.0.0.1 or [::1], whatever the port", () => {
    for (const url of ["http://localhost", "https://localhost:8443/", "http://127.0.0.1:8787", "http://[::1]:9000", "http://LOCALHOST"]) {
      expect(create(url, "off")).not.toThrow();
    }
  });

  it("is refused for misleading credentials, subdomains, other loopback addresses and any other host", () => {
    for (const url of ["http://localhost@evil.example", "http://127.0.0.1@evil.example/", "http://localhost.evil.example", "http://sub.localhost", "http://localhost.", "http://127.0.0.2", "http://[::2]", "http://[0:0:0:0:0:ffff:7f00:1]", "http://0.0.0.0", "https://embed.example"]) {
      expect(create(url, "off")).toThrow(offRefused);
    }
  });

  it("follows the page's own hostname in a browser, not the service URL", () => {
    vi.stubGlobal("location", { hostname: "localhost" });
    expect(create("https://embed.example", "off")).not.toThrow();
    vi.stubGlobal("location", { hostname: "[::1]" });
    expect(create("https://embed.example", "off")).not.toThrow();
    for (const hostname of ["app.example", "sub.localhost", "127.0.0.2", "localhost.evil.example"]) {
      vi.stubGlobal("location", { hostname });
      expect(create("http://127.0.0.1:8787", "off")).toThrow(offRefused);
    }
  });

  it("is the only value the switch takes: left out, the built-in verification runs on any host", () => {
    expect(create("https://embed.example", undefined)).not.toThrow();
    for (const verification of [{ verify: async () => true }, "on", false, null]) {
      expect(() => createChannel({ serviceURL: "https://embed.example", verification } as unknown as ChannelOptions)).toThrow(/left on or set to "off"/);
    }
  });
});

describe("the service URL", () => {
  it("is an http(s) root with no credentials, path, query or fragment", () => {
    for (const url of ["https://embed.example", "https://embed.example/", "https://embed.example:8443", "http://embed.example"]) {
      expect(create(url, undefined)).not.toThrow();
    }
    for (const url of ["https://user:secret@embed.example", "https://user@embed.example", "https://embed.example/v1", "https://embed.example/?", "https://embed.example/?x=1", "https://embed.example/#", "https://embed.example#a", "ftp://embed.example", "file:///tmp/x", "data:text/plain,x"]) {
      expect(create(url, undefined)).toThrow(urlRefused);
    }
    expect(create("not a url", undefined)).toThrow(TypeError);
  });
});

describe("outer requests", () => {
  it("build the handshake body of the vectors", () => {
    expect(handshakeBody(fromHex(vectors.handshake.nonce), fromHex(vectors.handshake.client_key))).toBe(vectors.handshake.request_body_utf8);
  });

  it("set only Content-Type, omit credentials and referrer and refuse redirects, on both routes", async () => {
    const enclave = fakeEnclave();
    const channel = channelFor(enclave);
    await echoed(await channel.request(call("GET")));
    const [handshakeRequest, tunnelRequest] = enclave.requests;
    const common = { method: "POST", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" };
    expect(handshakeRequest).toMatchObject({ ...common, url: "http://127.0.0.1:8787/v1/handshake", headers: { "content-type": "application/json" } });
    expect(tunnelRequest).toMatchObject({ ...common, headers: { "content-type": "application/octet-stream" } });
    expect(tunnelRequest?.url).toMatch(/^http:\/\/127\.0\.0\.1:8787\/v1\/c\/[A-Za-z0-9_-]{22}$/);
    const sent = JSON.parse(fromUTF8(handshakeRequest?.body ?? new Uint8Array(0)) ?? "") as Record<string, unknown>;
    expect(Object.keys(sent)).toEqual(["v", "nonce", "client_key"]);
  });

  it("carry credentials and every other header only inside the seal, with lower-case names, and any body as bytes", async () => {
    const { enclave, channel } = setup();
    const answer = await echoed(await channel.request(call("PATCH", "/v1/items/1?full=yes", { headers: { Authorization: "Bearer wst_secret", "X-Trace": "t" }, body: "naïve" })));
    expect(answer).toEqual({ method: "PATCH", path: "/v1/items/1?full=yes", headers: { authorization: "Bearer wst_secret", "x-trace": "t" }, body: "naïve" });
    for (const request of enclave.requests) {
      expect(Object.keys(request.headers)).toEqual(["content-type"]);
      expect(contains(request.body, utf8("wst_secret"))).toBe(false);
      expect(request.url).not.toContain("?");
    }
    const binary = Uint8Array.of(0, 255, 1, 254);
    enclave.tunnels.push(async (tunnel) => {
      expect(tunnel.body).toEqual(binary);
      return new Response((await tunnel.frames({ body: tunnel.body, headers: { "content-type": "application/octet-stream" } })).join(""), { headers: { "content-type": "text/event-stream" } });
    });
    const bytes = await channel.request(call("PUT", "/v1/blob", { body: binary }));
    expect(new Uint8Array(await (bytes as Response).arrayBuffer())).toEqual(binary);
  });
});
