import { afterEach, vi } from "vitest";
import { createAssistantClient } from "../../src/client.js";
import type { AssistantClient } from "../../src/client.js";
import { sealedFetch, trustingVerifier } from "./sealedFetch.js";

const opened: AssistantClient[] = [];

afterEach(() => {
  for (const client of opened.splice(0)) {
    client.close();
  }
});

export type Answer = (body: string) => Response;

export function sse(events: Record<string, unknown>[]): Response {
  const text = events.map((event, index) => `id: ${index + 1}\ndata: ${JSON.stringify({ seq: index + 1, ...event })}\n\n`).join("");
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

export function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

export const started = (turnID: string) => ({ kind: "turn.started", turnID, expiresAt: "2099-01-01T00:00:00.000Z" });
export const toolCall = { kind: "tool.call", callID: "c1", name: "getBalance", arguments: { currency: "EUR" } };
export const storedCall = { callID: "c1", name: "getBalance", arguments: { currency: "EUR" } };
export const entry = (sequence: number, turnID: string, rest: Record<string, unknown>) => ({ sequence, turnID, createdAt: "2026-11-18T12:00:00.000Z", ...rest });
export const record = (entries: unknown[]) => ({ conversationID: "c", title: "t", createdAt: "x", lastMessageAt: "x", openTurn: null, entries });

export function scripted(answers: Answer[]) {
  const bodies: string[] = [];
  const urls: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    bodies.push(String(init?.body ?? ""));
    urls.push(`${init?.method ?? "GET"} ${String(input)}`);
    const answer = answers.shift();
    if (!answer) {
      throw new Error("unexpected request");
    }
    return answer(String(init?.body ?? ""));
  });
  const client = createAssistantClient({ serviceURL: "https://embed.example", assistantID: "a", getSessionToken: async () => ({ token: "wst_test", expiresIn: 900 }), fetch: sealedFetch(fetcher), verification: trustingVerifier });
  opened.push(client);
  return { client, bodies, urls, conversation: client.openConversation("c") };
}
