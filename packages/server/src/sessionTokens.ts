import { sessionTokenPath, sessionTokenSchema } from "@wisp-embed/protocol/sessionToken";
import type { SessionToken } from "@wisp-embed/protocol/sessionToken";

export interface MintOptions {
  serviceURL: string;
  apiKey: string;
  assistantID: string;
  endUserID: string;
  promptVariables?: Record<string, string>;
  fetch?: typeof fetch;
}

export async function mintSessionToken(options: MintOptions): Promise<SessionToken> {
  const fetcher = options.fetch ?? globalThis.fetch;
  const response = await fetcher(`${options.serviceURL.replace(/\/$/, "")}${sessionTokenPath(options.assistantID)}`, {
    method: "POST",
    headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ endUserID: options.endUserID, promptVariables: options.promptVariables ?? {} }),
    redirect: "error",
  });
  if (response.status !== 201) {
    await response.body?.cancel();
    throw new Error(`Minting a Session Token failed with HTTP ${response.status}`);
  }
  const minted = sessionTokenSchema.safeParse(await response.json().catch(() => undefined));
  if (!minted.success) {
    throw new Error("Minting a Session Token returned an unexpected body");
  }
  return minted.data;
}
