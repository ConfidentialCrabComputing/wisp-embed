import { afterEach, describe, expect, it, vi } from "vitest";
import { channelError, fakeEnclave } from "../../sdk/tests/helpers/fakeEnclave.js";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";
import { createServerClient } from "../src/serverClient.js";
import type { ServerClient } from "../src/serverClient.js";

const apiKey = `wek_${"k".repeat(22)}_${"s".repeat(43)}`;
const opened: ServerClient[] = [];

afterEach(() => {
  for (const client of opened.splice(0)) {
    client.close();
  }
});

function clientAnswering(inner: typeof fetch) {
  const outer = vi.fn<typeof fetch>(sealedFetch(inner));
  const client = createServerClient({ serviceURL: "http://127.0.0.1:8787", apiKey, verification: "off", fetch: outer });
  opened.push(client);
  return { client, outer };
}

function answering(status: number, body: unknown) {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

describe("the server client", () => {
  it("mints a Session Token through the channel, with the API key sealed and no Origin, credential or other header outside", async () => {
    const inner = answering(201, { token: "wst_abc", expiresAt: "2026-11-17T16:15:00.000Z", expiresIn: 900 });
    const { client, outer } = clientAnswering(inner);
    expect(await client.mintSessionToken({ assistantID: "a b", endUserID: "user-42", usageGroupID: "cabinet-7", promptVariables: { plan: "pro" } })).toEqual({ token: "wst_abc", expiresAt: "2026-11-17T16:15:00.000Z", expiresIn: 900 });
    const [url, init] = inner.mock.calls[0] ?? [];
    expect([url, init?.method, init?.headers]).toEqual(["https://embed.example/v1/assistants/a%20b/session-tokens", "POST", { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }]);
    expect(JSON.parse(String(init?.body))).toEqual({ endUserID: "user-42", usageGroupID: "cabinet-7", promptVariables: { plan: "pro" } });
    for (const [, outerInit] of outer.mock.calls) {
      expect([Object.keys(outerInit?.headers ?? {}), outerInit?.credentials, outerInit?.referrerPolicy, outerInit?.redirect]).toEqual([["Content-Type"], "omit", "no-referrer", "error"]);
      expect(JSON.stringify(outerInit?.headers)).not.toContain(apiKey);
    }
  });

  it("sends an empty variable map and no usage group when none is given, and a generic sealed request", async () => {
    const inner = answering(201, { token: "wst_abc", expiresIn: 900 });
    const { client } = clientAnswering(inner);
    await client.mintSessionToken({ assistantID: "a", endUserID: "user-42" });
    expect(String(inner.mock.calls[0]?.[1]?.body)).toBe(JSON.stringify({ endUserID: "user-42", promptVariables: {} }));
    const listed = await client.request({ method: "GET", path: "/v1/assistants" });
    expect(listed).toBeInstanceOf(Response);
    expect([inner.mock.calls[1]?.[1]?.method, inner.mock.calls[1]?.[1]?.headers]).toEqual(["GET", { authorization: `Bearer ${apiKey}` }]);
  });

  it("names only the HTTP status or the channel failure, never the key", async () => {
    const refused = clientAnswering(answering(404, { error: "assistantNotFound" })).client.mintSessionToken({ assistantID: "a", endUserID: "user-42" });
    await expect(refused).rejects.toThrow("Minting a Session Token failed with HTTP 404");
    await refused.catch((error: unknown) => expect(String(error)).not.toContain(apiKey));
    const lost = clientAnswering(vi.fn<typeof fetch>(async () => Promise.reject(new TypeError("offline")))).client.mintSessionToken({ assistantID: "a", endUserID: "u" });
    await expect(lost).rejects.toThrow("Minting a Session Token failed: responseLost");
  });

  it("throws a MintFailed that keeps the typed failure, a refusal's status and a busy channel's retry time", async () => {
    const refused = clientAnswering(answering(404, { error: "assistantNotFound" })).client.mintSessionToken({ assistantID: "a", endUserID: "u" });
    await expect(refused).rejects.toMatchObject({ name: "MintFailed", failure: { failure: "refused", httpStatus: 404 } });
    const enclave = fakeEnclave();
    enclave.tunnels.push(() => channelError("busy", { "retry-after": "5" }));
    const busy = createServerClient({ serviceURL: "http://127.0.0.1:8787", apiKey, verification: "off", fetch: enclave.fetch });
    opened.push(busy);
    await expect(busy.mintSessionToken({ assistantID: "a", endUserID: "u" })).rejects.toMatchObject({ name: "MintFailed", failure: { failure: "busy", retryAt: expect.any(Number) } });
  });

  it("refuses a body that is not a Session Token", async () => {
    await expect(clientAnswering(answering(201, { token: "" })).client.mintSessionToken({ assistantID: "a", endUserID: "u" })).rejects.toMatchObject({
      name: "MintFailed",
      message: "Minting a Session Token returned an unexpected body",
      failure: { failure: "unexpectedBody" },
    });
    const notJSON = vi.fn<typeof fetch>(async () => new Response("<html>", { status: 201 }));
    await expect(clientAnswering(notJSON).client.mintSessionToken({ assistantID: "a", endUserID: "u" })).rejects.toThrow("unexpected body");
  });
});
