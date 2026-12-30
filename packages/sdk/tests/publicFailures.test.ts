import { afterEach, describe, expect, it } from "vitest";
import { createAssistantClient } from "../src/client.js";
import type { AssistantClient } from "../src/client.js";
import { RequestFailed } from "../src/transport.js";
import { channelError, fakeEnclave } from "./helpers/fakeEnclave.js";

let client: AssistantClient | undefined;

afterEach(() => {
  client?.close();
  client = undefined;
});

describe("a channel failure reaching public SDK calls", () => {
  it("keeps its name and the handshake's retry time, and no handshake leaves before that time", async () => {
    const enclave = fakeEnclave();
    enclave.handshakes.push(() => channelError("busy", { "retry-after": "5" }));
    client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken: async () => ({ token: "wst_test", expiresIn: 900 }), fetch: enclave.fetch, verification: "off" });
    const before = Date.now();
    const first = await client.openConversation("c").sendMessage("Hi");
    expect(first).toMatchObject({ status: "failed", reason: "channelFailed", endedBy: "transport", retryAt: expect.any(String) });
    const retryAt = Date.parse((first as { retryAt: string }).retryAt);
    expect(retryAt - before).toBeGreaterThanOrEqual(5_000);
    expect(retryAt - Date.now()).toBeLessThanOrEqual(5_000);
    const listing = await client.listConversations().catch((error: unknown) => error);
    expect(listing).toBeInstanceOf(RequestFailed);
    expect(listing).toMatchObject({ reason: "channelFailed", retryAt: (first as { retryAt: string }).retryAt });
    expect(enclave.handshakeCount()).toBe(1);
  });
});
