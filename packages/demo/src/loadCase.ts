/* Kept apart from demoConfig.ts so that the main page, which mints no token, does not load the token's schema. */
import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import { loadConfig, sessionTokenRoute } from "./demoConfig.js";
import type { CaseConnection } from "./demoConfig.js";

/* Everything a case page needs to reach its Assistant. `as` names the person a page with several people is signed in as. The backend keeps the API key; the page gets only tokens. */
export async function loadCase(key: string, as = ""): Promise<CaseConnection> {
  const config = await loadConfig();
  const assistantID = config.assistants[key];
  if (!assistantID) {
    throw new Error(`No Assistant for the case "${key}": run pnpm --filter @wisp-embed/demo provision`);
  }
  return {
    serviceURL: config.serviceURL,
    assistantID,
    verification: config.verification,
    getSessionToken: async () => {
      const response = await fetch(`${sessionTokenRoute}?case=${key}&as=${as}`, { method: "POST" });
      if (!response.ok) {
        throw new Error(`The demo backend answered HTTP ${response.status}`);
      }
      return sessionTokenSchema.parse(await response.json());
    },
  };
}
