import { staffHeader } from "../connectorRoutes.js";
import type { ToolLevel } from "../pack.js";
import type { OfficeState, Theme } from "./view.js";

export interface OfficeAnswer {
  office: OfficeState;
  assistant?: { assistantID: string; serviceURL: string; name: string; welcome: string; questions: string[]; tools: { name: string; level: ToolLevel }[] };
}

export interface People {
  business: string;
  theme: Theme;
  people: { staffID: string; name: string; role: string }[];
}

export const officeBase = "/office/api";

async function call<T>(method: "GET" | "POST", path: string, body?: object): Promise<T> {
  const answer = await fetch(`${officeBase}/${path}`, { method, headers: { "content-type": "application/json", [staffHeader]: "1" }, body: body && JSON.stringify(body) });
  if (!answer.ok) {
    throw new Error(String(answer.status));
  }
  return (await answer.json()) as T;
}

export const officeAPI = {
  read: () => call<OfficeAnswer>("GET", "office"),
  people: () => call<People>("GET", "people"),
  signIn: (staffID: string) => call<object>("POST", "signin", { staffID }),
  signOut: () => call<object>("POST", "signout", {}),
  reset: () => call<object>("POST", "reset", {}),
};
