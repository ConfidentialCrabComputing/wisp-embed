import { afterEach, describe, expect, it } from "vitest";
import { startHarness } from "../helpers/channelHarness.js";
import type { Harness } from "../helpers/channelHarness.js";
import { exchange, openChannel, postFrame, sealFrame } from "../helpers/fakeEnclave.js";

const transportHeaders = ["connection", "content-length", "date", "keep-alive", "transfer-encoding"];
const exposed = { "access-control-allow-origin": "*", "access-control-expose-headers": "Retry-After", "cache-control": "no-store" };
const preflight = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST", "access-control-allow-headers": "Content-Type", "access-control-max-age": "1800", "cache-control": "no-store" };

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

function headersOf(response: Response): Record<string, string> {
  return Object.fromEntries([...response.headers].filter(([name]) => !transportHeaders.includes(name)));
}

describe("the public routes", () => {
  it("answer preflights for any origin with exactly the preflight headers", async () => {
    harness = await startHarness();
    for (const path of ["/v1/handshake", "/v1/c/AAAAAAAAAAAAAAAAAAAAAA"]) {
      const response = await fetch(`${harness.url}${path}`, {
        method: "OPTIONS",
        headers: { origin: "https://any.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
      });
      expect(response.status).toBe(204);
      expect(headersOf(response)).toEqual(preflight);
    }
  });

  it("answer 404 with the CORS headers on every other path and method, and never reach the router", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    const attempts: [string, string][] = [
      ["GET", "/v1/handshake"],
      ["PUT", "/v1/handshake"],
      ["DELETE", "/v1/handshake"],
      ["POST", "/v1/handshake/"],
      ["GET", `/v1/c/${channel.channelID}`],
      ["PATCH", `/v1/c/${channel.channelID}`],
      ["POST", `/v1/c/${channel.channelID}/more`],
      ["POST", "/v1/c/"],
      ["GET", "/"],
      ["POST", "/echo/direct"],
      ["GET", "/echo/direct"],
      ["OPTIONS", "/echo/direct"],
      ["POST", "/v1/assistants/00000000-0000-4000-8000-000000000000/conversations/00000000-0000-4000-8000-000000000000/turns"],
      ["HEAD", "/v1/handshake"],
      ["OPTIONS", "/v1/c/x"],
      ["OPTIONS", `/v1/c/${"+".repeat(22)}`],
      ["OPTIONS", `/v1/c/${channel.channelID}A`],
      ["OPTIONS", "/v1/c/AAAAAAAAAAAAAAAAAAAAAB"],
    ];
    for (const [method, path] of attempts) {
      const response = await fetch(`${harness.url}${path}`, { method });
      expect([method, path, response.status]).toEqual([method, path, 404]);
      expect(headersOf(response)).toEqual(exposed);
    }
    expect(harness.controls.calls).toEqual([]);
  });

  it("put the CORS headers and Cache-Control on the handshake answer and the tunnel stream", async () => {
    harness = await startHarness();
    const handshake = await fetch(`${harness.url}/v1/handshake`, { method: "POST", body: "{}" });
    expect(headersOf(handshake)).toEqual({ ...exposed, "content-type": "application/json" });
    const channel = await openChannel(harness.url);
    const response = await postFrame(channel, await sealFrame(channel, 0, { method: "GET", path: "/echo/headers", headers: {} }));
    expect(response.status).toBe(200);
    expect(headersOf(response)).toEqual({ ...exposed, "content-type": "text/event-stream" });
    await response.body?.cancel();
  });

  it("log one record per outer request with only the route, status, duration and channel error", async () => {
    harness = await startHarness();
    const channel = await openChannel(harness.url);
    await exchange(channel, 0, { method: "POST", path: "/echo/secret-path?marker=inner-query", headers: { authorization: "Bearer secret-token" } }, new TextEncoder().encode("secret body"));
    const replayed = await postFrame(channel, await sealFrame(channel, 0, { method: "GET", path: "/echo/again", headers: {} }));
    expect(replayed.status).toBe(409);
    await fetch(`${harness.url}/v1/c/${channel.channelID}`, { method: "OPTIONS" });
    await fetch(`${harness.url}/nowhere`);
    await harness.close();
    expect(harness.logs.map(({ durationMs, ...rest }) => [typeof durationMs, rest])).toEqual([
      ["number", { route: "handshake", status: 200 }],
      ["number", { route: "tunnel", status: 200 }],
      ["number", { route: "tunnel", status: 409, channelError: "counter_replayed" }],
      ["number", { route: "tunnel", status: 204 }],
    ]);
    const written = JSON.stringify(harness.logs);
    for (const secret of [channel.channelID, "secret", "marker", "inner-query", "echo"]) {
      expect(written).not.toContain(secret);
    }
  });
});
