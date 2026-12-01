import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";

export const configRoute = "/api/config";
export const sessionTokenRoute = "/api/session-token";

/* What the page's backend tells the page. `verification: "off"` only comes from the local stack (pnpm demo). */
export interface DemoConfig {
  serviceURL: string;
  verification?: "off";
  assistants: Record<string, string>;
}

export interface CaseConnection {
  serviceURL: string;
  assistantID: string;
  verification?: "off";
  getSessionToken: () => Promise<SessionToken>;
}

export async function loadConfig(): Promise<DemoConfig> {
  const response = await fetch(configRoute);
  if (!response.ok) {
    throw new Error(`The demo backend answered HTTP ${response.status}`);
  }
  return (await response.json()) as DemoConfig;
}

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
