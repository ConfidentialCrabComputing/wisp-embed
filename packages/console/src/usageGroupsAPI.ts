import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import type {
  Outcome,
  UsagePeriod,
  UsageReportTotals,
} from "./managementAPI.js";

export interface UsageGroupPolicy {
  defaultMonthlyTokenLimit: number | null;
  required: boolean;
}

export interface UsageGroup {
  usageGroupID: string;
  monthlyTokenLimit: number | null;
  limitSource: "group" | "default" | "none";
  usedTokens: number;
  heldTokens: number;
  remainingTokens: number | null;
}

export interface UsageGroupMonth {
  month: string;
  group: UsageGroup;
}

export interface UsageGroupReport extends UsagePeriod {
  rows: (UsageReportTotals & {
    usageGroupID: string;
    bucket: string;
    assistantID: string;
    modelID: string;
  })[];
}

export interface UsageGroupsAPI {
  readUsageGroupPolicy: () => Promise<Outcome<UsageGroupPolicy>>;
  writeUsageGroupPolicy: (
    policy: UsageGroupPolicy,
  ) => Promise<Outcome<UsageGroupPolicy>>;
  readUsageGroup: (usageGroupID: string) => Promise<Outcome<UsageGroupMonth>>;
  writeUsageGroupLimit: (
    usageGroupID: string,
    monthlyTokenLimit: number | null,
  ) => Promise<Outcome<UsageGroupMonth>>;
  readUsageGroupReport: (
    usageGroupID: string,
    period: UsagePeriod,
  ) => Promise<Outcome<UsageGroupReport>>;
}

type Call = <T>(
  request: ManagementRequest,
  read: (body: unknown) => T,
) => Promise<Outcome<T>>;

function firstGroup(body: unknown): UsageGroupMonth {
  const { month, groups } = body as { month: string; groups: UsageGroup[] };
  const [group] = groups;
  if (group === undefined) {
    throw new Error("The service answered for no usage group");
  }
  return { month, group };
}

export function usageGroupsAPI(call: Call): UsageGroupsAPI {
  return {
    readUsageGroupPolicy: () =>
      call(
        { method: "GET", path: "/v1/usage-groups/policy" },
        (body) => body as UsageGroupPolicy,
      ),
    writeUsageGroupPolicy: (policy) =>
      call(
        { method: "PUT", path: "/v1/usage-groups/policy", body: policy },
        (body) => body as UsageGroupPolicy,
      ),
    readUsageGroup: (usageGroupID) =>
      call(
        {
          method: "POST",
          path: "/v1/usage-groups/read",
          body: { usageGroupIDs: [usageGroupID] },
        },
        firstGroup,
      ),
    writeUsageGroupLimit: (usageGroupID, monthlyTokenLimit) =>
      call(
        {
          method: "PUT",
          path: "/v1/usage-groups/limit",
          body: { usageGroupID, monthlyTokenLimit },
        },
        firstGroup,
      ),
    readUsageGroupReport: (usageGroupID, period) =>
      call(
        {
          method: "POST",
          path: "/v1/usage-groups/report",
          body: { ...period, usageGroupIDs: [usageGroupID] },
        },
        (body) => body as UsageGroupReport,
      ),
  };
}
