import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ManagementRequest } from "@usewisp/embed-sdk/managementClient";
import { afterEach, describe, expect, it } from "vitest";
import type { Usage, UsageReport } from "../src/managementAPI.js";
import { createManagementAPI } from "../src/managementAPI.js";
import { currentMonth } from "../src/operatorUsageScreen.js";
import { RefreshProvider } from "../src/refresh.js";
import {
  monthDates,
  monthPeriod,
  recentMonths,
  UsageScreen,
} from "../src/usageScreen.js";
import { assistant, deferred, fakeClient, json, models } from "./fixtures.js";
import type { Answer, FakeClient } from "./fixtures.js";

type Handler = (request: ManagementRequest) => Answer | undefined;
type Row = UsageReport["rows"][number];

const zone = process.env.TZ;

afterEach(() => {
  cleanup();
  if (zone === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = zone;
  }
});

const usage: Usage = {
  month: "2026-02",
  organization: {
    monthlyTokenLimit: 1_000_000,
    usedTokens: 1_365,
    remainingTokens: 990_000,
  },
  assistants: [],
};

function row(
  bucket: string,
  assistantID: string,
  modelID: string,
  inputTokens: number,
  outputTokens: number,
  costUSD: number | null,
  dictatedSeconds = 0,
): Row {
  const priced = {
    bucket,
    assistantID,
    modelID,
    inputTokens,
    cachedInputTokens: 0,
    outputTokens,
    dictatedSeconds,
    records: 1,
    estimatedRecords: 0,
    unpricedRecords: 0,
    costUSD: 0,
  };
  if (costUSD === null) {
    return { ...priced, unpricedRecords: 1 };
  }
  return { ...priced, costUSD };
}

const report: UsageReport = {
  from: "2026-02-01",
  to: "2026-02-28",
  granularity: "day",
  organization: {
    inputTokens: 3_090,
    cachedInputTokens: 0,
    outputTokens: 310,
    dictatedSeconds: 12,
    records: 5,
    estimatedRecords: 0,
    unpricedRecords: 1,
    costUSD: 2.5,
  },
  rows: [
    row("2026-02-02", "a1", "fake-model", 1_000, 100, 1),
    row("2026-02-02", "a1", "whisper", 0, 0, 0, 12),
    row("2026-02-03", "a1", "fake-model", 500, 50, 0.5),
    row("2026-02-03", "a1", "fake-other", 1_500, 150, 1),
    row("2026-02-03", "gone", "retired", 90, 10, null),
  ],
};

function isReport(request: ManagementRequest): boolean {
  return request.path.startsWith("/v1/usage/report?");
}

function usageService(
  reportBody: UsageReport = report,
  override: Handler = () => undefined,
): FakeClient {
  return fakeClient((request) => {
    const answer = override(request);
    if (answer) {
      return answer;
    }
    if (request.path === "/v1/assistants") {
      return json(200, { assistants: [assistant()] });
    }
    if (request.path === "/v1/models") {
      return json(200, { models });
    }
    if (isReport(request)) {
      const query = new URLSearchParams(request.path.split("?")[1]);
      return json(200, {
        ...reportBody,
        from: query.get("from"),
        to: query.get("to"),
      });
    }
    return json(200, usage);
  });
}

function renderScreen(client: FakeClient) {
  return render(<UsageScreen api={createManagementAPI(client)} />);
}

async function tableRows(name: string): Promise<(string | null)[]> {
  const table = await screen.findByRole("table", { name });
  await within(table).findAllByText(/Support|Deleted|No usage|\d/);
  return within(table)
    .getAllByRole("row")
    .map((entry) => entry.textContent);
}

describe("the usage screen", () => {
  it("shows the month's limit, and the service's month per Assistant and model and per day, with dictation and the service's cost", async () => {
    const client = usageService();
    renderScreen(client);
    expect(await tableRows("Usage per Assistant")).toEqual([
      "AssistantModelInput tokensOutput tokensTotal tokensDictationEst. cost",
      "Deleted Assistantretired90101000 sec—",
      "SupportFake Model1,5001501,6500 sec$1.50",
      "SupportFake Other1,5001501,6500 sec$1.00",
      "Supportwhisper00012 sec$0.00",
    ]);
    expect(await tableRows("Usage per day")).toEqual([
      "DayInput tokensOutput tokensTotal tokensDictationEst. cost",
      "Mon 2 February1,0001001,10012 sec$1.00",
      "Tue 3 February2,0902102,3000 sec≥ $1.50",
    ]);
    const limit = screen.getByLabelText("Organization limit");
    expect(within(limit).getByText("1,000,000 tokens")).toBeTruthy();
    expect(within(limit).getByText("1,365 tokens")).toBeTruthy();
    expect(within(limit).getByText("990,000 tokens")).toBeTruthy();
    const total = screen.getByLabelText("Month total");
    expect(within(total).getByText("3,400")).toBeTruthy();
    expect(within(total).getByText("12 sec")).toBeTruthy();
    expect(within(total).getByText("≥ $2.50")).toBeTruthy();
    expect(screen.queryByText(/cached/i)).toBeNull();
    expect(
      client.requests.filter(isReport).map((request) => request.path),
    ).toEqual([
      "/v1/usage/report?from=2026-02-01&to=2026-02-28&granularity=day",
    ]);
    expect(screen.getByLabelText("Month").textContent).toBe(
      "From 1 February 2026 to 28 February 2026 (UTC)",
    );
  });

  it("shows an unknown Organization cost as a dash and a tiny cost as under a cent", async () => {
    renderScreen(
      usageService({
        ...report,
        organization: {
          ...report.organization,
          costUSD: 0,
          unpricedRecords: 5,
        },
        rows: [row("2026-02-02", "a1", "fake-model", 10, 1, 0.000_02)],
      }),
    );
    expect(await tableRows("Usage per Assistant")).toContain(
      "SupportFake Model101110 sec< $0.01",
    );
    expect(
      within(screen.getByLabelText("Month total")).getByText("—"),
    ).toBeTruthy();
  });

  it("reads the month chosen in the picker, and keeps it when an earlier month answers late", async () => {
    const late = deferred<Response>();
    const client = usageService(report, (request) => {
      if (isReport(request) && request.path.includes("from=2026-02-01")) {
        return late.promise;
      }
      return undefined;
    });
    renderScreen(client);
    const [, previous] = recentMonths(usage.month);
    const { from, to } = monthPeriod(previous?.value ?? "");
    const choose = (label: string) => {
      fireEvent.click(screen.getByRole("combobox", { name: "Month (UTC)" }));
      fireEvent.click(screen.getByRole("option", { name: label }));
    };
    await waitFor(() =>
      expect(client.requests.filter(isReport)).toHaveLength(1),
    );
    choose(previous?.label ?? "");
    expect(await tableRows("Usage per day")).toContain(
      "Mon 2 February1,0001001,10012 sec$1.00",
    );
    expect(client.requests.filter(isReport).at(-1)?.path).toBe(
      `/v1/usage/report?from=${from}&to=${to}&granularity=day`,
    );
    late.resolve(json(200, { ...report, rows: [] }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByText("No usage in this month.")).toBeNull();
    const period = `From ${monthDates(previous?.value ?? "").start} to ${monthDates(previous?.value ?? "").end} (UTC)`;
    expect(screen.getByLabelText("Month").textContent).toBe(period);
    choose(previous?.label ?? "");
    expect(client.requests.filter(isReport)).toHaveLength(2);
    expect(screen.getByLabelText("Month").textContent).toBe(period);
  });

  it("offers the service's month and the eleven before it, across a year change", () => {
    const months = recentMonths("2026-02");
    expect(months).toHaveLength(12);
    expect(months.slice(0, 3)).toEqual([
      { value: "2026-02", label: "February 2026" },
      { value: "2026-01", label: "January 2026" },
      { value: "2025-12", label: "December 2025" },
    ]);
    expect(months.at(-1)).toEqual({ value: "2025-03", label: "March 2025" });
  });

  it("follows the service's month on Refresh until a month is chosen", async () => {
    let month = "2026-02";
    const client = usageService(report, (request) => {
      if (request.path === "/v1/usage") {
        return json(200, { ...usage, month });
      }
      return undefined;
    });
    render(
      <RefreshProvider>
        <UsageScreen api={createManagementAPI(client)} />
      </RefreshProvider>,
    );
    await tableRows("Usage per day");
    month = "2026-03";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText(/From 1 March 2026/)).toBeTruthy();
    const picker = screen.getByRole("combobox", { name: "Month (UTC)" });
    expect(picker.textContent).toBe("March 2026");
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: "January 2026" }));
    expect(await screen.findByText(/From 1 January 2026/)).toBeTruthy();
    month = "2026-04";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      client.requests.filter(isReport).map((request) => request.path),
    ).not.toContain(
      "/v1/usage/report?from=2026-04-01&to=2026-04-30&granularity=day",
    );
    expect(screen.getByLabelText("Month").textContent).toContain(
      "1 January 2026",
    );
  });

  it("keeps the report on screen while Refresh reads it again", async () => {
    const again = deferred<Response>();
    const client = usageService(report, (request) => {
      if (isReport(request) && client.requests.filter(isReport).length > 1) {
        return again.promise;
      }
      return undefined;
    });
    render(
      <RefreshProvider>
        <UsageScreen api={createManagementAPI(client)} />
      </RefreshProvider>,
    );
    await tableRows("Usage per day");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(client.requests.filter(isReport)).toHaveLength(2);
    expect(screen.queryByText("Loading usage report…")).toBeNull();
    expect(screen.getByRole("table", { name: "Usage per day" })).toBeTruthy();
    again.resolve(json(200, { ...report, rows: [] }));
    expect(await screen.findAllByText("No usage in this month.")).toHaveLength(
      2,
    );
  });

  it("derives the UTC month bounds and period whatever the local time zone", () => {
    for (const timeZone of [
      "Pacific/Kiritimati",
      "America/Los_Angeles",
      "UTC",
    ]) {
      process.env.TZ = timeZone;
      expect(monthDates("2026-01")).toEqual({
        start: "1 January 2026",
        end: "31 January 2026",
      });
      expect(monthDates("2028-02")).toEqual({
        start: "1 February 2028",
        end: "29 February 2028",
      });
      expect(monthDates("2026-12")).toEqual({
        start: "1 December 2026",
        end: "31 December 2026",
      });
      expect(monthPeriod("2028-02")).toEqual({
        from: "2028-02-01",
        to: "2028-02-29",
      });
      expect(monthPeriod("2026-12")).toEqual({
        from: "2026-12-01",
        to: "2026-12-31",
      });
    }
  });

  it("shows a lookup state, not Deleted Assistant, while names load or when they fail", async () => {
    const names = deferred<Response>();
    renderScreen(
      usageService(report, (request) => {
        if (request.path === "/v1/assistants") {
          return names.promise;
        }
        return undefined;
      }),
    );
    expect(
      await screen.findAllByText("Loading the Assistant name…"),
    ).toHaveLength(4);
    expect(screen.queryByText("Deleted Assistant")).toBeNull();
    names.resolve(json(503, { error: "memberAuthUnavailable" }));
    expect(
      await screen.findByText("Assistant gone (name not loaded)"),
    ).toBeTruthy();
    expect(screen.queryByText("Deleted Assistant")).toBeNull();
  });

  it("says when there is no usage in the month", async () => {
    renderScreen(usageService({ ...report, rows: [] }));
    expect(await screen.findAllByText("No usage in this month.")).toHaveLength(
      2,
    );
  });

  it("explains a refusal and an unknown outcome of the limit and of the report, and reads this month when the limit fails", async () => {
    const refused = usageService(report, (request) => {
      if (request.path === "/v1/usage") {
        return json(401, { error: "unauthenticated" });
      }
      return undefined;
    });
    renderScreen(refused);
    expect(
      await screen.findByText(/Your sign-in could not be verified/),
    ).toBeTruthy();
    await screen.findByLabelText("Month");
    const { from, to } = monthPeriod(currentMonth());
    expect(
      refused.requests.filter(isReport).map((request) => request.path),
    ).toEqual([`/v1/usage/report?from=${from}&to=${to}&granularity=day`]);
    cleanup();
    renderScreen(
      usageService(report, (request) => {
        if (request.path === "/v1/usage") {
          return { failure: "responseLost" };
        }
        if (isReport(request)) {
          return { failure: "responseLost" };
        }
        return undefined;
      }),
    );
    expect(
      await screen.findByText("The usage could not be loaded."),
    ).toBeTruthy();
    expect(
      await screen.findByText("The usage report could not be loaded."),
    ).toBeTruthy();
  });

  it("drops the usage that arrives after unmount", async () => {
    const pending = deferred<Response>();
    const view = renderScreen(
      usageService(report, (request) => {
        if (request.path === "/v1/usage" || isReport(request)) {
          return pending.promise;
        }
        return undefined;
      }),
    );
    expect(screen.getByText("Loading usage…")).toBeTruthy();
    expect(screen.getByText("Loading usage report…")).toBeTruthy();
    view.unmount();
    pending.resolve(json(200, usage));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByRole("table")).toBeNull();
  });
});
