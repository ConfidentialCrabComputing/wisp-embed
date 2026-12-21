import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { createMemoryKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import type { BrowserKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import { describe, expect, inject, it } from "vitest";
import { markers } from "./markers.js";

async function backend<T>(path: string, body: Record<string, string> = {}): Promise<T> {
  const response = await fetch(`${inject("backendURL")}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) {
    throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

function signedIn(serviceURL: string, assistantID: string, endUserID: string, browserKeyStore?: BrowserKeyStore): AssistantClient {
  const getSessionToken = () => backend<SessionToken>("/token", { assistantID, endUserID });
  return createAssistantClient({ serviceURL, assistantID, verification: "off", getSessionToken, browserKey: true, browserKeyStore });
}

async function listed(client: AssistantClient): Promise<string[]> {
  return (await client.listConversations()).conversations.map((conversation) => conversation.conversationID).sort();
}

describe("a browserKey Assistant in Chromium", () => {
  it("keeps this browser's history from a fresh token of the same End User elsewhere, finds it again after a reload, and keeps two End Users of this browser apart", async () => {
    const { serviceURL, assistantID } = await backend<{ serviceURL: string; assistantID: string }>("/setupKeyBound", { origin: location.origin });
    const here = signedIn(serviceURL, assistantID, "ada");
    const elsewhere = signedIn(serviceURL, assistantID, "ada", createMemoryKeyStore());
    const mine = here.startConversation();
    const theirs = elsewhere.startConversation();
    expect(await Promise.all([mine.sendMessage("From this browser"), theirs.sendMessage("From another browser")])).toEqual([
      { status: "completed", text: markers.reply },
      { status: "completed", text: markers.reply },
    ]);
    expect([await listed(here), await listed(elsewhere)]).toEqual([[mine.conversationID], [theirs.conversationID]]);
    await expect(elsewhere.openConversation(mine.conversationID).read()).rejects.toMatchObject({ httpStatus: 404, code: "conversationNotFound" });
    here.close();
    elsewhere.close();

    const reloaded = signedIn(serviceURL, assistantID, "ada");
    expect(await listed(reloaded)).toEqual([mine.conversationID]);
    expect((await reloaded.openConversation(mine.conversationID).read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    const sharing = signedIn(serviceURL, assistantID, "bao");
    expect(await listed(sharing)).toEqual([]);
    reloaded.close();
    sharing.close();
  });
});
