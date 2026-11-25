import { vi } from "vitest";
import { createAssistantClient } from "../../src/client.js";
import type { AssistantClient } from "../../src/client.js";
import { attestedQuote, pinsDocument, signedPins, withPins } from "./attestation.js";
import type { PinsAnswer, PinSet } from "./attestation.js";
import { eventStream, fakeEnclave } from "./fakeEnclave.js";
import type { FakeEnclave } from "./fakeEnclave.js";

const opened: AssistantClient[] = [];

export function closeClients(): void {
  for (const client of opened.splice(0)) {
    client.close();
  }
}

export function listing(enclave: FakeEnclave): void {
  enclave.tunnels.push(async (call) => eventStream((await call.frames({ body: JSON.stringify({ conversations: [] }) })).join("")));
}

export async function listed(enclave: FakeEnclave, client: AssistantClient): Promise<unknown> {
  listing(enclave);
  return client.listConversations().catch((error: unknown) => error);
}

export async function testPins(): Promise<PinSet> {
  return (await attestedQuote(new Uint8Array(64))).pins;
}

export async function pinsAnswer(sets: PinSet[]): Promise<PinsAnswer> {
  const text = await signedPins(pinsDocument(sets));
  return () => new Response(text, { headers: { "content-type": "application/json" } });
}

export async function attestingEnclave() {
  const enclave = fakeEnclave({ attest: async (reportData) => (await attestedQuote(reportData)).attested });
  return { enclave, pins: withPins(enclave.fetch, await pinsAnswer([await testPins()])) };
}

export async function embedClient(getSessionToken = vi.fn(async () => ({ token: "wst_test", expiresIn: 900 }))) {
  const { enclave, pins } = await attestingEnclave();
  const client = createAssistantClient({ serviceURL: "https://embed.example", assistantID: "a", getSessionToken, fetch: pins.fetch });
  opened.push(client);
  return { enclave, pins, client, getSessionToken };
}
