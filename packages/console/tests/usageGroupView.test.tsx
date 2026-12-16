import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, describe, expect, it } from "vitest";
import { createManagementAPI } from "../src/managementAPI.js";
import type { UsageGroup, UsageGroupPolicy } from "../src/usageGroupsAPI.js";
import { UsageScreen } from "../src/usageScreen.js";
import { assistant, deferred, fakeClient, json, models } from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

type Handler = (request: ManagementRequest) => Answer | undefined;

afterEach(() => {
  cleanup();
});

const policy: UsageGroupPolicy = { defaultMonthlyTokenLimit: 1_000, required: false };

function group(usageGroupID: string, overrides: Partial<UsageGroup> = {}): UsageGroup {
  return { usageGroupID, monthlyTokenLimit: 1_000, limitSource: "default", usedTokens: 300, heldTokens: 50, remainingTokens: 650, ...overrides };
}

function reportRow(usageGroupID: string, inputTokens: number) {
  return { usageGroupID, bucket: "2026-02-02", assistantID: "a1", modelID: "fake-model", inputTokens, cachedInputTokens: 0, outputTokens: 10, dictatedSeconds: 0, records: 1, estimatedRecords: 0, unpricedRecords: 0, costUSD: 0.25 };
}

function groupService(override: Handler = () => undefined): FakeClient {
  return fakeClient((request) => {
    const answer = override(request);
    if (answer) {
      return answer;
    }
    const body = request.body as { usageGroupIDs?: string[]; usageGroupID?: string; monthlyTokenLimit?: number | null; from?: string; to?: string; granularity?: string };
    if (request.path === "/v1/assistants") {
      return json(200, { assistants: [assistant()] });
    }
    if (request.path === "/v1/models") {
      return json(200, { models });
    }
    if (request.path === "/v1/usage-groups/policy") {
      return json(200, request.body ?? policy);
    }
    if (request.path === "/v1/usage-groups/read") {
      return json(200, { month: "2026-02", groups: [group(body.usageGroupIDs?.[0] ?? "")] });
    }
    if (request.path === "/v1/usage-groups/limit") {
      const own = body.monthlyTokenLimit ?? null;
      let changed = group(body.usageGroupID ?? "");
      if (own !== null) {
        changed = group(body.usageGroupID ?? "", { monthlyTokenLimit: own, limitSource: "group", remainingTokens: Math.max(0, own - 350) });
      }
      return json(200, { month: "2026-02", groups: [changed] });
    }
    if (request.path === "/v1/usage-groups/report") {
      return json(200, { from: body.from, to: body.to, granularity: body.granularity, rows: [{ ...reportRow(body.usageGroupIDs?.[0] ?? "", 1_200), cachedInputTokens: 300, records: 2, estimatedRecords: 1 }] });
    }
    return json(404, { error: "routeNotFound" });
  });
}

function renderScreen(client: FakeClient) {
  return render(<UsageScreen api={createManagementAPI(client)} />);
}

function lookUp(usageGroupID: string): void {
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  const field = screen.getByLabelText("Usage group ID");
  fireEvent.change(field, { target: { value: usageGroupID } });
  fireEvent.submit(field);
}

function openSettings(): void {
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  fireEvent.click(screen.getByRole("button", { name: "Usage group settings" }));
}

async function changeLimit(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: "Change limit" }));
  return screen.getByLabelText("Own monthly limit (tokens)");
}

function sent(client: FakeClient, path: string) {
  return client.requests.filter((request) => request.path === path).map(({ method, body }) => ({ method, body }));
}

describe("the usage groups on the Usage screen", () => {
  it("saves the rules for every group: an empty default is no limit, and a wrong number is not sent", async () => {
    const client = groupService();
    renderScreen(client);
    openSettings();
    const limit = await screen.findByLabelText("Default monthly limit per group (tokens)");
    expect((limit as HTMLInputElement).value).toBe("1000");
    fireEvent.change(limit, { target: { value: "-5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
    expect(await screen.findByText("Write a whole number of tokens, 0 or more.")).toBeTruthy();
    fireEvent.change(limit, { target: { value: "" } });
    fireEvent.click(screen.getByLabelText("Require a usage group on each Session Token"));
    fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(sent(client, "/v1/usage-groups/policy")).toEqual([
      { method: "GET", body: undefined },
      { method: "PUT", body: { defaultMonthlyTokenLimit: null, required: true } },
    ]);
    expect((screen.getByLabelText("Require a usage group on each Session Token") as HTMLInputElement).checked).toBe(true);
  });

  it("looks up a group by its exact ID, with its limit, its used and held tokens and its usage report", async () => {
    const client = groupService();
    renderScreen(client);
    lookUp(" Cabinet Dupont ");
    const limit = await screen.findByLabelText("Usage group limit");
    expect(within(limit).getByText("1,000 tokens")).toBeTruthy();
    expect(within(limit).getByText("300 tokens")).toBeTruthy();
    expect(within(limit).getByText("650 tokens")).toBeTruthy();
    expect(screen.getByText("This group follows the default limit of the usage group settings.")).toBeTruthy();
    expect(screen.getByText(/Remaining tokens also subtract the 50 tokens/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show" }).textContent).toBe("Group:  Cabinet Dupont ");
    const table = await screen.findByRole("table", { name: "Usage per Assistant" });
    expect(await within(table).findByText("1,200")).toBeTruthy();
    expect(within(table).getAllByRole("row").map((entry) => entry.textContent)).toContain("SupportFake Model1,200300101,210 includes 1 estimated call0 sec$0.25");
    expect(within(screen.getByLabelText("Period total")).getByText("300")).toBeTruthy();
    expect(screen.getByText(/^Includes 1 estimated call\. An estimated call ended without a usage report/)).toBeTruthy();
    expect(sent(client, "/v1/usage-groups/read")).toEqual([{ method: "POST", body: { usageGroupIDs: [" Cabinet Dupont "] } }]);
    expect(sent(client, "/v1/usage-groups/report")).toEqual([{ method: "POST", body: { from: "2026-02-01", to: "2026-02-28", granularity: "day", usageGroupIDs: [" Cabinet Dupont "] } }]);
  });

  it("sets the group's own limit, then gives it back the default", async () => {
    const client = groupService();
    renderScreen(client);
    lookUp("cabinet-a");
    const own = await changeLimit();
    expect(screen.queryByRole("button", { name: "Use the default" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    expect(await screen.findByText("Write a whole number of tokens, 0 or more.")).toBeTruthy();
    fireEvent.change(own, { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    await screen.findByText("This group has its own limit.", { exact: false });
    expect(within(screen.getByLabelText("Usage group limit")).getByText("5,000 tokens")).toBeTruthy();
    expect(screen.queryByLabelText("Own monthly limit (tokens)")).toBeNull();
    await changeLimit();
    fireEvent.click(screen.getByRole("button", { name: "Use the default" }));
    await screen.findByText("This group follows the default limit of the usage group settings.");
    expect(sent(client, "/v1/usage-groups/limit")).toEqual([
      { method: "PUT", body: { usageGroupID: "cabinet-a", monthlyTokenLimit: 5_000 } },
      { method: "PUT", body: { usageGroupID: "cabinet-a", monthlyTokenLimit: null } },
    ]);
  });

  it("shows the service's refusal of a limit, and never the answer for a group looked up before", async () => {
    const late = deferred<Response>();
    const client = groupService((request) => {
      const body = request.body as { usageGroupIDs?: string[] } | undefined;
      if (request.path === "/v1/usage-groups/read" && body?.usageGroupIDs?.[0] === "first") {
        return late.promise;
      }
      if (request.path === "/v1/usage-groups/limit") {
        return json(400, { error: "invalidRequest", issues: [{ path: "monthlyTokenLimit", message: "Too big" }] });
      }
      return undefined;
    });
    renderScreen(client);
    lookUp("first");
    lookUp("second");
    await screen.findByLabelText("Usage group limit");
    late.resolve(json(200, { month: "2026-02", groups: [group("first", { usedTokens: 999 })] }));
    await late.promise;
    await new Promise((settled) => setTimeout(settled, 20));
    expect(screen.queryByText("999 tokens")).toBeNull();
    expect(within(screen.getByLabelText("Usage group limit")).getByText("300 tokens")).toBeTruthy();
    fireEvent.change(await changeLimit(), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limit" }));
    expect(await screen.findByText("Too big")).toBeTruthy();
  });

  it("shows a group with the new default once the rules are saved", async () => {
    let defaultLimit = 1_000;
    const client = groupService((request) => {
      if (request.path === "/v1/usage-groups/policy" && request.method === "PUT") {
        defaultLimit = (request.body as UsageGroupPolicy).defaultMonthlyTokenLimit ?? 0;
        return undefined;
      }
      if (request.path === "/v1/usage-groups/read") {
        return json(200, { month: "2026-02", groups: [group("cabinet-a", { monthlyTokenLimit: defaultLimit })] });
      }
      return undefined;
    });
    renderScreen(client);
    lookUp("cabinet-a");
    const limit = await screen.findByLabelText("Usage group limit");
    expect(within(limit).getByText("1,000 tokens")).toBeTruthy();
    openSettings();
    fireEvent.change(await screen.findByLabelText("Default monthly limit per group (tokens)"), { target: { value: "4000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
    expect((await screen.findByRole("status")).textContent).toBe("The rules are saved.");
    lookUp("cabinet-a");
    expect(await within(await screen.findByLabelText("Usage group limit")).findByText("4,000 tokens")).toBeTruthy();
  });

  it("still loads the usage report of the current month when the group read fails", async () => {
    const client = groupService((request) => {
      if (request.path === "/v1/usage-groups/read") {
        return json(500, { error: "internalError" });
      }
      return undefined;
    });
    renderScreen(client);
    lookUp("cabinet-a");
    const table = await screen.findByRole("table", { name: "Usage per Assistant" });
    expect(await within(table).findByText("1,200")).toBeTruthy();
    expect(screen.queryByLabelText("Usage group limit")).toBeNull();
  });

  it("drops the saved status when a later save of the rules fails", async () => {
    let writes = 0;
    const client = groupService((request) => {
      if (request.path === "/v1/usage-groups/policy" && request.method === "PUT") {
        writes += 1;
        if (writes === 2) {
          return json(500, { error: "internalError" });
        }
      }
      return undefined;
    });
    renderScreen(client);
    openSettings();
    const limit = await screen.findByLabelText("Default monthly limit per group (tokens)");
    fireEvent.change(limit, { target: { value: "2000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
    expect(await screen.findByText("The rules are saved.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Default monthly limit per group (tokens)"), { target: { value: "3000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
    await waitFor(() => expect(writes).toBe(2));
    await waitFor(() => expect(screen.queryByText("The rules are saved.")).toBeNull());
  });

  it("says when the service refuses the rules", async () => {
    renderScreen(groupService((request) => {
      if (request.path === "/v1/usage-groups/policy") {
        return json(403, { error: "forbidden" });
      }
      return undefined;
    }));
    openSettings();
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
