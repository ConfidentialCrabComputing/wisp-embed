import { randomUUID } from "node:crypto";
import { createAssistantClient } from "@wisp-embed/sdk/client";
import { conversationPath } from "@wisp-embed/protocol/conversation";
import { turnPath } from "@wisp-embed/protocol/turn";
import { afterEach, describe, expect, it } from "vitest";
import { createTestAssistant, createTestOrganization } from "../helpers/api.js";
import { freePort, startChildService } from "../helpers/childService.js";
import type { ChildService } from "../helpers/childService.js";
import { exchange, openChannel } from "../helpers/fakeEnclave.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import type { FakeProxy } from "../helpers/fakeProxy.js";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { modelRequests, serviceConfig, tokenSource } from "../helpers/stack.js";

let fake: FakeProxy | undefined;
let child: ChildService | undefined;

afterEach(async () => {
  await child?.kill();
  await fake?.close();
  child = undefined;
  fake = undefined;
});

describe("a service killed during a Turn", () => {
  it("names no Turn running once restarted, keeps the opening it stored, and accepts the End User's next message at once", { timeout: 60_000 }, async () => {
    fake = await startFakeProxy();
    const config = serviceConfig(fake, { port: await freePort(), stallTimeoutMs: 10_000 });
    child = await startChildService(config);
    const organization = await createTestOrganization(child.url);
    const assistant = await createTestAssistant(child.url, organization.bootstrapKey.key);
    const { token } = await mintSessionToken({ serviceURL: child.url, apiKey: organization.bootstrapKey.key, assistantID: assistant.assistantID, endUserID: "restarted", promptVariables: { plan: "pro" } });
    const conversationID = randomUUID();
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    fake.set({ scenario: "stall", deltas: ["Half"] });
    const lost = serviceFetch(`${child.url}${turnPath(assistant.assistantID, conversationID)}`, { method: "POST", headers, body: JSON.stringify({ messageID: randomUUID(), message: { text: "Before" }, createsConversation: true }) }).then((response) => response.text()).catch(() => "");
    const current = fake;
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (modelRequests(current).length > 0) {
          clearInterval(check);
          resolve();
        }
      }, 20);
    });
    await child.kill();
    await lost;
    child = await startChildService({ ...config, proxyRefreshToken: fake.issued.at(-1) ?? fake.initialRefreshToken });
    fake.set({ scenario: "reply" });
    const channel = await openChannel(child.url);
    const read = async (counter: number) => JSON.parse((await exchange(channel, counter, { method: "GET", path: conversationPath(assistant.assistantID, conversationID), headers })).text) as { runningMessageID: string | null; entries: { kind: string }[] };
    const restarted = await read(1);
    expect([restarted.runningMessageID, restarted.entries.map((entry) => entry.kind)]).toEqual([null, ["endUserMessage"]]);
    const body = new TextEncoder().encode(JSON.stringify({ messageID: randomUUID(), message: { text: "After" } }));
    const next = await exchange(channel, 2, { method: "POST", path: turnPath(assistant.assistantID, conversationID), headers }, body);
    expect([next.head.status, next.text.includes("turn.completed")]).toEqual([200, true]);
    expect((await read(3)).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "endUserMessage", "assistantMessage"]);
  });

  it("lets the SDK deliver the next Turn once after a restart, without an error, on a stored Conversation and as the first Turn of a new one", { timeout: 60_000 }, async () => {
    fake = await startFakeProxy();
    const config = serviceConfig(fake, { port: await freePort() });
    child = await startChildService(config);
    const organization = await createTestOrganization(child.url);
    const assistant = await createTestAssistant(child.url, organization.bootstrapKey.key);
    const storedClient = createAssistantClient({ serviceURL: child.url, assistantID: assistant.assistantID, getSessionToken: tokenSource(child.url, organization.bootstrapKey.key, assistant.assistantID), verification: "off" });
    const freshClient = createAssistantClient({ serviceURL: child.url, assistantID: assistant.assistantID, getSessionToken: tokenSource(child.url, organization.bootstrapKey.key, assistant.assistantID), verification: "off" });
    const stored = storedClient.startConversation();
    expect(await stored.sendMessage("Before")).toEqual({ status: "completed", text: "Hello world" });
    expect(await freshClient.startConversation().sendMessage("Warm")).toEqual({ status: "completed", text: "Hello world" });
    await child.kill();
    child = await startChildService({ ...config, proxyRefreshToken: fake.issued.at(-1) ?? fake.initialRefreshToken });
    const before = modelRequests(fake).length;
    expect(await stored.sendMessage("After")).toEqual({ status: "completed", text: "Hello world" });
    const fresh = freshClient.startConversation();
    expect(await fresh.sendMessage("First")).toEqual({ status: "completed", text: "Hello world" });
    expect(modelRequests(fake).length - before).toBe(2);
    expect((await stored.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage", "endUserMessage", "assistantMessage"]);
    expect((await fresh.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    storedClient.close();
    freshClient.close();
  });
});
