import { vi } from "vitest";
import { emptyHouseStyle } from "@usewisp/embed-protocol/houseStyle";
import type { HouseStyle, StoredHouseStyle } from "@usewisp/embed-protocol/houseStyle";
import { defaultPresentation } from "@usewisp/embed-protocol/installation";
import type { Appearance, Installation, Presentation } from "@usewisp/embed-protocol/installation";
import type { BackOfficeKey } from "@usewisp/embed-protocol/backOfficeKey";
import type { Assistant, AssistantDocument } from "../src/assistantForm.js";
import type { ConnectRequest, DisconnectRequest } from "../src/connectRequest.js";
import type { ManagementAPI, Outcome } from "../src/managementAPI.js";
import { document as supportDocument, models } from "./fixtures.js";
import { wispOrganizationID } from "./signedFakes.js";

export const publicKey = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
export const openID = "7c9e6679-7425-40de-944b-e07fc1f90ae1";
export const staffID = "7c9e6679-7425-40de-944b-e07fc1f90ae2";
export const installationID = "7c9e6679-7425-40de-944b-e07fc1f90ae3";
export const formerKeyID = "7c9e6679-7425-40de-944b-e07fc1f90ae4";
const then = "2026-12-20T10:00:00.000Z";

export const request: ConnectRequest = {
  v: 1,
  siteOrigin: "https://shop.example",
  siteName: "North Street",
  pack: "woocommerce",
  publicKey,
  state: "s".repeat(43),
  returnURL: "https://shop.example/wp-admin/admin.php?page=wisp-embed",
  contentURL: "https://shop.example/wp-json/wisp/v1/content",
  helpURL: "mailto:hello@shop.example",
  locale: "en",
  shown: false,
  accent: "#7a1f3d",
};

export const disconnectRequest: DisconnectRequest = {
  v: 1,
  siteOrigin: request.siteOrigin,
  siteName: request.siteName,
  installationID,
  staffAssistantID: staffID,
  keyID: formerKeyID,
  state: request.state,
  returnURL: request.returnURL,
};

export interface Stored {
  assistants: Assistant[];
  installations: Installation[];
  keys: BackOfficeKey[];
  looks: Record<string, Appearance>;
  files: Record<string, { fileID: string; name: string }[]>;
  houseStyle: HouseStyle;
}

const tool = (name: string) => ({ name, description: name, parameters: { type: "object" }, timeoutSeconds: 30 });

export function assistantOf(assistantID: string, changes: Partial<AssistantDocument>, createdAt = then): Assistant {
  return { assistantID, createdAt, updatedAt: createdAt, modelWithdrawal: null, document: { ...supportDocument, allowedOrigins: [request.siteOrigin], ...changes } };
}

export function installationOf(changes: Partial<Installation> = {}): Installation {
  return { installationID, assistantID: openID, siteOrigin: request.siteOrigin, panelOrigin: "https://panel.example", active: true, createdAt: then, updatedAt: then, ...changes };
}

/** A shop that was connected before, with settings that a Member changed since. */
export function connectedBefore(): Partial<Stored> {
  const written = { template: "Written by hand", variables: [] };
  const look: Presentation = { ...defaultPresentation("North Street"), welcome: "Our own words" };
  return {
    assistants: [
      assistantOf(openID, { name: "Kept public", access: "noBackend", publicAccess: true, prompt: written, clientTools: [tool("readStock")], limits: { ...supportDocument.limits, tokensPerDay: 4_000_000, tokensPerMonth: 60_000_000 } }),
      assistantOf(staffID, { name: "Kept staff", access: "endUser", prompt: written, clientTools: [tool("readProducts")] }),
    ],
    installations: [installationOf()],
    keys: [{ keyID: formerKeyID, assistantID: staffID, name: "North Street", publicKey: "former", createdAt: then, lastUsedAt: null }],
    looks: { [openID]: { assistantID: openID, draft: look, published: { version: 3, publishedAt: then, presentation: look }, updatedAt: then } },
    files: { [openID]: [{ fileID: "old-1", name: "products-1.md" }, { fileID: "old-2", name: "products-2.md" }, { fileID: "own", name: "opening hours.md" }] },
  };
}

export const ok = <T,>(value: T): Outcome<T> => ({ kind: "ok", value });
const missing: Outcome<never> = { kind: "refused", status: 404, error: "notFound" };

/** The management API over a small store, so that a test reads what a journey left. */
export function fakeAPI(initial: Partial<Stored> = {}) {
  const stored: Stored = { assistants: [], installations: [], keys: [], looks: {}, files: {}, houseStyle: emptyHouseStyle, ...structuredClone(initial) };
  let count = 0;
  const next = () => {
    count += 1;
    return `made-${count}`;
  };
  const found = (assistantID: string) => stored.assistants.find((assistant) => assistant.assistantID === assistantID);
  const written = (assistantID: string, changes: Partial<AssistantDocument>): Outcome<Assistant> => {
    const assistant = found(assistantID);
    if (!assistant) {
      return missing;
    }
    assistant.document = { ...assistant.document, ...changes };
    return ok(assistant);
  };
  const lookOf = (assistantID: string): Appearance => {
    stored.looks[assistantID] ??= { assistantID, draft: defaultPresentation("x"), published: null, updatedAt: null };
    return stored.looks[assistantID];
  };
  const api = {
    listModels: vi.fn(async () => ok(models)),
    readOrganization: vi.fn(async () => ok({ organizationID: wispOrganizationID, name: "Agency", monthlyTokenLimit: 50_000_000, hasRecoveryKey: true, hasPasskeys: false, selfService: false, passkeyOwned: false, limitRequestedAt: null })),
    listAssistants: vi.fn(async () => ok([...stored.assistants])),
    readAssistant: vi.fn(async (assistantID: string) => {
      const assistant = found(assistantID);
      return (assistant && ok(assistant)) ?? missing;
    }),
    createAssistant: vi.fn(async (made: AssistantDocument) => {
      const assistant = assistantOf(next(), made, new Date().toISOString());
      stored.assistants.push(assistant);
      return ok(assistant) as Outcome<Assistant>;
    }),
    replaceAssistant: vi.fn(async (assistantID: string, replaced: AssistantDocument) => written(assistantID, replaced)),
    setPublicAccess: vi.fn(async (assistantID: string, publicAccess: boolean) => written(assistantID, { publicAccess })),
    listFiles: vi.fn(async (assistantID: string) => ok({ revision: 1, files: [...(stored.files[assistantID] ?? [])] })),
    uploadFile: vi.fn(async (assistantID: string, fileID: string, upload: { name: string }) => {
      stored.files[assistantID] = [...(stored.files[assistantID] ?? []), { fileID, name: upload.name }];
      return ok({});
    }),
    deleteFile: vi.fn(async (assistantID: string, fileID: string) => {
      stored.files[assistantID] = (stored.files[assistantID] ?? []).filter((file) => file.fileID !== fileID);
      return ok(undefined);
    }),
    readAppearance: vi.fn(async (assistantID: string) => ok(lookOf(assistantID))),
    saveAppearance: vi.fn(async (assistantID: string, draft: Presentation) => ok(Object.assign(lookOf(assistantID), { draft, updatedAt: then }))),
    publishAppearance: vi.fn(async (assistantID: string) => {
      const look = lookOf(assistantID);
      return ok(Object.assign(look, { published: { version: 1, publishedAt: then, presentation: look.draft } }));
    }),
    readHouseStyle: vi.fn(async (): Promise<Outcome<StoredHouseStyle>> => ok({ houseStyle: stored.houseStyle, updatedAt: null })),
    listInstallations: vi.fn(async () => ok({ panelBase: "https://panel.example", installations: stored.installations.map((entry) => ({ ...entry })) })),
    createInstallation: vi.fn(async (made: { assistantID: string; siteOrigin: string }) => {
      const installation = installationOf({ ...made, installationID: next() });
      stored.installations.push(installation);
      return ok(installation);
    }),
    setInstallationActive: vi.fn(async (id: string, active: boolean) => {
      const installation = stored.installations.find((entry) => entry.installationID === id);
      return (installation && ok(Object.assign(installation, { active }))) ?? missing;
    }),
    listBackOfficeKeys: vi.fn(async () => ok([...stored.keys])),
    revokeBackOfficeKey: vi.fn(async (keyID: string): Promise<Outcome<void>> => {
      const before = stored.keys.length;
      stored.keys = stored.keys.filter((key) => key.keyID !== keyID);
      if (stored.keys.length === before) {
        return missing;
      }
      return ok(undefined);
    }),
  };
  return { api, stored, asAPI: api as unknown as ManagementAPI };
}

export function siteContent(...names: string[]) {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ files: names.map((name) => ({ name, content: `# ${name}` })) })));
}
