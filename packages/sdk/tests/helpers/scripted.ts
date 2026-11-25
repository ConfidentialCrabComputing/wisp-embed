import { afterEach, vi } from "vitest";
import { createAssistantClient } from "../../src/client.js";
import type { AssistantClient } from "../../src/client.js";
import { parseJSON } from "../../src/channelService.js";
import { sealedFetch } from "./sealedFetch.js";

const opened: AssistantClient[] = [];

afterEach(() => {
  for (const client of opened.splice(0)) {
    client.close();
  }
});

export type Answer = (body: string) => Response | Promise<Response>;

export function sse(events: Record<string, unknown>[]): Response {
  const text = events.map((event, index) => `id: ${index + 1}\ndata: ${JSON.stringify({ seq: index + 1, ...event })}\n\n`).join("");
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

export function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

export const started = (turnID: string) => ({ kind: "turn.started", turnID });
export const toolCall = { kind: "tool.call", callID: "c1", name: "getBalance", arguments: { currency: "EUR" } };
export const storedCall = { callID: "c1", name: "getBalance", arguments: { currency: "EUR" } };
export const entry = (sequence: number, turnID: string, rest: Record<string, unknown>) => ({ sequence, turnID, createdAt: "2026-11-18T12:00:00.000Z", ...rest });
export const record = (entries: unknown[], runningMessageID: string | null = null) => ({ conversationID: "c", title: "t", createdAt: "x", lastMessageAt: "x", runningMessageID, entries });

const sentIDs: string[] = [];

export function sentMessageID(index = -1): string {
  return sentIDs.at(index) ?? "00000000-0000-4000-8000-000000000000";
}

function withoutMessageID(body: string): string {
  const parsed = parseJSON(body);
  if (typeof parsed !== "object" || parsed === null || !("messageID" in parsed) || typeof parsed.messageID !== "string") {
    return body;
  }
  sentIDs.push(parsed.messageID);
  const { messageID: _messageID, ...rest } = parsed;
  return JSON.stringify(rest);
}

export function scripted(answers: Answer[], getSessionToken = async () => ({ token: "wst_test", expiresIn: 900 })) {
  const bodies: string[] = [];
  const urls: string[] = [];
  sentIDs.length = 0;
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    bodies.push(withoutMessageID(String(init?.body ?? "")));
    urls.push(`${init?.method ?? "GET"} ${String(input)}`);
    const answer = answers.shift();
    if (!answer) {
      throw new Error("unexpected request");
    }
    return answer(String(init?.body ?? ""));
  });
  const client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, fetch: sealedFetch(fetcher), verification: "off" });
  opened.push(client);
  return { client, bodies, urls, conversation: client.openConversation("c") };
}
