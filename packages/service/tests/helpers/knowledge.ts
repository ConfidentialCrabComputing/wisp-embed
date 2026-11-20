import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { call } from "./api.js";
import { waitFor } from "./stack.js";
import type { Stack } from "./stack.js";

export const helpCenter = readFileSync(new URL("../fixtures/knowledge/help-center.md", import.meta.url), "utf8");

export const cancelling = "[1] help-center.md > Help Center > Subscriptions > Cancelling a subscription\nTo cancel a subscription, open Settings, then Billing";

export async function uploadKnowledge(target: Stack, name: string, content: string): Promise<string> {
  const fileID = randomUUID();
  const base = `/v1/assistants/${target.assistant.assistantID}/knowledge-base`;
  const answer = await call(target.service.url, "PUT", `${base}/files/${fileID}`, { key: target.key, body: { name, mediaType: "text/markdown", content } });
  if (answer.status !== 202) {
    throw new Error(`upload answered ${answer.status}`);
  }
  await waitFor(async () => (await call<{ files: { state: string }[] }>(target.service.url, "GET", base, { key: target.key })).body.files.every((file) => file.state === "indexed"), 1_000);
  return fileID;
}
