import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";

/* Under /embed, as the built files are: that is the part of this site the main site passes on, so the main page reaches both from usewisp.io/embed. */
export const configRoute = "/embed/api/config";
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
