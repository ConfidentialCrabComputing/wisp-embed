import { sessionTokenSchema } from "@wisp-embed/protocol/sessionToken";
import type { SessionToken } from "@wisp-embed/protocol/sessionToken";
import { sessionTokenRoute } from "../demoUser.js";

export async function fetchSessionToken(): Promise<SessionToken> {
  const response = await fetch(sessionTokenRoute, { method: "POST" });
  if (!response.ok) {
    throw new Error(`The Tallyfox backend answered HTTP ${response.status}`);
  }
  return sessionTokenSchema.parse(await response.json());
}
