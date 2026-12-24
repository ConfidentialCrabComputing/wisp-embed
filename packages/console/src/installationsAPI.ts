import { appearancePath, appearanceSchema, installationListSchema, installationPath, installationSchema, installationsPath } from "@usewisp/embed-protocol/installation";
import type { Appearance, Installation, Presentation } from "@usewisp/embed-protocol/installation";
import { backOfficeKeyListSchema, backOfficeKeyPath, backOfficeKeysPath } from "@usewisp/embed-protocol/backOfficeKey";
import type { BackOfficeKey } from "@usewisp/embed-protocol/backOfficeKey";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import type { Outcome } from "./managementAPI.js";

export interface InstallationList {
  panelBase: string;
  installations: Installation[];
}

export interface InstallationsAPI {
  readAppearance: (assistantID: string) => Promise<Outcome<Appearance>>;
  saveAppearance: (assistantID: string, draft: Presentation, ifUpdatedAt: string | null) => Promise<Outcome<Appearance>>;
  publishAppearance: (assistantID: string, ifUpdatedAt: string | null) => Promise<Outcome<Appearance>>;
  listInstallations: () => Promise<Outcome<InstallationList>>;
  createInstallation: (installation: { assistantID: string; siteOrigin: string }) => Promise<Outcome<Installation>>;
  setInstallationActive: (installationID: string, active: boolean) => Promise<Outcome<Installation>>;
  deleteInstallation: (installationID: string) => Promise<Outcome<void>>;
  listBackOfficeKeys: () => Promise<Outcome<BackOfficeKey[]>>;
  revokeBackOfficeKey: (keyID: string) => Promise<Outcome<void>>;
}

type Call = <T>(request: ManagementRequest, read: (body: unknown) => T, expectsBody?: boolean) => Promise<Outcome<T>>;

export function installationsAPI(call: Call): InstallationsAPI {
  const appearance = (body: unknown) => appearanceSchema.parse(body);
  const installation = (body: unknown) => installationSchema.parse(body);
  return {
    readAppearance: (assistantID) => call({ method: "GET", path: appearancePath(assistantID) }, appearance),
    saveAppearance: (assistantID, draft, ifUpdatedAt) => call({ method: "PUT", path: appearancePath(assistantID), body: { draft, ifUpdatedAt } }, appearance),
    publishAppearance: (assistantID, ifUpdatedAt) => call({ method: "POST", path: `${appearancePath(assistantID)}/publish`, body: { ifUpdatedAt } }, appearance),
    listInstallations: () => call({ method: "GET", path: installationsPath }, (body) => installationListSchema.parse(body)),
    createInstallation: (body) => call({ method: "POST", path: installationsPath, body }, installation),
    setInstallationActive: (installationID, active) => call({ method: "PUT", path: `${installationPath(installationID)}/active`, body: { active } }, installation),
    deleteInstallation: (installationID) => call({ method: "DELETE", path: installationPath(installationID) }, () => undefined, false),
    listBackOfficeKeys: () => call({ method: "GET", path: backOfficeKeysPath }, (body) => backOfficeKeyListSchema.parse(body).backOfficeKeys),
    revokeBackOfficeKey: (keyID) => call({ method: "DELETE", path: backOfficeKeyPath(keyID) }, () => undefined, false),
  };
}
