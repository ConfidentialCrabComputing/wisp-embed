import type { ManagementClient } from "@usewisp/embed-sdk/managementClient";
import { send } from "./managementAPI.js";
import type { Outcome } from "./managementAPI.js";

export interface OperatorOrganization {
  organizationID: string;
  name: string;
  monthlyTokenLimit: number;
  clerkOrganizationID: string | null;
  createdAt: string;
}

export interface OrganizationRequest {
  name: string;
  monthlyTokenLimit: number;
  enrollmentPublicKey: string;
  clerkOrganizationID?: string;
}

export interface CreatedOrganization {
  organizationID: string;
  name: string;
  monthlyTokenLimit: number;
  createdAt: string;
}

export interface OperatorUsageRow {
  organizationID: string;
  assistantID: string;
  modelID: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  dictatedSeconds: number;
  records: number;
  estimatedRecords: number;
}

export interface OperatorUsage {
  month: string;
  rows: OperatorUsageRow[];
}

export interface OperatorAPI {
  listOrganizations: () => Promise<Outcome<OperatorOrganization[]>>;
  createOrganization: (
    request: OrganizationRequest,
  ) => Promise<Outcome<CreatedOrganization>>;
  setMonthlyTokenLimit: (
    organizationID: string,
    monthlyTokenLimit: number,
  ) => Promise<Outcome<CreatedOrganization>>;
  linkClerkOrganization: (
    organizationID: string,
    clerkOrganizationID: string,
  ) => Promise<Outcome<void>>;
  readUsage: (month: string) => Promise<Outcome<OperatorUsage>>;
}

const organizationsPath = "/v1/operator/organizations";

function organizationPath(organizationID: string, part: string): string {
  return `${organizationsPath}/${encodeURIComponent(organizationID)}/${part}`;
}

function nothing(): void {}

export function createOperatorAPI(
  client: Pick<ManagementClient, "request">,
): OperatorAPI {
  return {
    listOrganizations: () =>
      send(
        client,
        { method: "GET", path: organizationsPath },
        (body) =>
          (body as { organizations: OperatorOrganization[] }).organizations,
      ),
    createOrganization: (request) =>
      send(
        client,
        { method: "POST", path: organizationsPath, body: request },
        (body) => body as CreatedOrganization,
      ),
    setMonthlyTokenLimit: (organizationID, monthlyTokenLimit) =>
      send(
        client,
        {
          method: "PUT",
          path: organizationPath(organizationID, "monthly-token-limit"),
          body: { monthlyTokenLimit },
        },
        (body) => body as CreatedOrganization,
      ),
    linkClerkOrganization: (organizationID, clerkOrganizationID) =>
      send(
        client,
        {
          method: "PUT",
          path: organizationPath(organizationID, "clerk-organization"),
          body: { clerkOrganizationID },
        },
        nothing,
        false,
      ),
    readUsage: (month) =>
      send(
        client,
        {
          method: "GET",
          path: `/v1/operator/usage?month=${encodeURIComponent(month)}`,
        },
        (body) => body as OperatorUsage,
      ),
  };
}
