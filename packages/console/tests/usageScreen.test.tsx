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
  monthOptions,
  monthPeriod,
  recentMonths,
  reportPeriod,
  yearOptions,
} from "../src/usageReportPanel.js";
import { periodDates } from "../src/usageReportTables.js";
import { UsageScreen } from "../src/usageScreen.js";
import { bucketLabel } from "../src/usageSums.js";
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
  assistantBudgets: [],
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
        granularity: query.get("granularity"),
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
      "AssistantModelInput tokensCached inputOutput tokensTotal tokensDictationEst. cost",
      "Deleted Assistant goneretired900101000 sec—",
      "SupportFake Model1,50001501,6500 sec$1.50",
      "SupportFake Other1,50001501,6500 sec$1.00",
      "Supportwhisper000012 secNot priced",
      "SupportAll models3,00003003,30012 sec$2.50",
    ]);
    expect(await tableRows("Usage per day")).toEqual([
      "DayInput tokensCached inputOutput tokensTotal tokensDictationEst. cost",
      "Mon 2 February1,00001001,10012 sec$1.00",
      "Tue 3 February2,09002102,3000 sec≥ $1.50",
    ]);
    expect(
      screen.getByRole("heading", { name: "Per Assistant and model" }),
    ).toBeTruthy();
    const chart = screen.getByRole("group", { name: "Chart value" });
    const perAssistant = screen.getByRole("table", {
      name: "Usage per Assistant",
    });
    expect(
      chart.compareDocumentPosition(perAssistant) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole("table", { name: "Usage per day" }).className).toBe(
      "visually-hidden",
    );
    const limit = screen.getByLabelText("Organization limit");
    expect(within(limit).getByText("1,000,000 tokens")).toBeTruthy();
    expect(within(limit).getByText("1,365 tokens")).toBeTruthy();
    expect(within(limit).getByText("990,000 tokens")).toBeTruthy();
    const total = screen.getByLabelText("Period total");
    expect(within(total).getByText("3,400")).toBeTruthy();
    expect(within(total).getByText("12 sec")).toBeTruthy();
    expect(within(total).getByText("≥ $2.50")).toBeTruthy();
    expect(within(total).getByText("0")).toBeTruthy();
    expect(screen.queryByText(/estimated call/)).toBeNull();
    expect(
      client.requests.filter(isReport).map((request) => request.path),
    ).toEqual([
      "/v1/usage/report?from=2026-02-01&to=2026-02-28&granularity=day",
    ]);
    expect(screen.getByLabelText("Period").textContent).toBe(
      "From 1 February 2026 to 28 February 2026 (UTC)",
    );
  });

  it("groups the month by hour and week, and a year by month, and hides the report of another grouping while the new one loads", async () => {
    const hours = deferred<Response>();
    const client = usageService(report, (request) => {
      const query = new URLSearchParams(request.path.split("?")[1]);
      const granularity = query.get("granularity");
      const base = { ...report, from: query.get("from"), to: query.get("to") };
      if (!isReport(request) || granularity === "day") {
        return undefined;
      }
      if (granularity === "hour") {
        return hours.promise;
      }
      if (granularity === "week") {
        return json(200, {
          ...base,
          granularity,
          rows: [row("2026-01-26", "a1", "fake-model", 1_000, 100, 1)],
        });
      }
      return json(200, {
        ...base,
        granularity,
        rows: [row("2025-02-01", "a1", "fake-model", 20, 2, 0.5)],
      });
    });
    renderScreen(client);
    await tableRows("Usage per day");
    const choose = (picker: string, option: string) => {
      fireEvent.click(screen.getByRole("combobox", { name: picker }));
      fireEvent.click(screen.getByRole("option", { name: option }));
    };
    choose("Group by", "Hour");
    expect(
      screen.getByRole("heading", { name: "Usage per hour" }),
    ).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Usage per day" })).toBeNull();
    expect(screen.getByText("Loading usage report…")).toBeTruthy();
    hours.resolve(
      json(200, {
        ...report,
        granularity: "hour",
        rows: [
          row("2026-02-02T09:00:00Z", "a1", "fake-model", 300, 30, 0.25),
          row("2026-02-02T14:00:00Z", "a1", "fake-model", 700, 70, 0.75),
        ],
      }),
    );
    expect(await tableRows("Usage per hour")).toEqual([
      "HourInput tokensCached inputOutput tokensTotal tokensDictationEst. cost",
      "Mon 2 February at 09:003000303300 sec$0.25",
      "Mon 2 February at 14:007000707700 sec$0.75",
    ]);
    choose("Group by", "Week");
    expect(await tableRows("Usage per week")).toEqual([
      "WeekInput tokensCached inputOutput tokensTotal tokensDictationEst. cost",
      "Week of Mon 26 January 20261,00001001,1000 sec$1.00",
    ]);
    choose("Group by", "Month");
    expect(screen.queryByRole("combobox", { name: "Month (UTC)" })).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Year (UTC)" }).textContent,
    ).toContain("2026");
    choose("Year (UTC)", "2025");
    expect(await tableRows("Usage per month")).toEqual([
      "MonthInput tokensCached inputOutput tokensTotal tokensDictationEst. cost",
      "February 20252002220 sec$0.50",
    ]);
    expect(screen.getByLabelText("Period").textContent).toBe(
      "From 1 January 2025 to 31 December 2025 (UTC)",
    );
    expect(
      client.requests.filter(isReport).map((request) => request.path),
    ).toEqual([
      "/v1/usage/report?from=2026-02-01&to=2026-02-28&granularity=day",
      "/v1/usage/report?from=2026-02-01&to=2026-02-28&granularity=hour",
      "/v1/usage/report?from=2026-02-01&to=2026-02-28&granularity=week",
      "/v1/usage/report?from=2026-01-01&to=2026-12-31&granularity=month",
      "/v1/usage/report?from=2025-01-01&to=2025-12-31&granularity=month",
    ]);
  });

  it("keeps the year and the month in step across the groupings", async () => {
    const client = usageService();
    renderScreen(client);
    await tableRows("Usage per day");
    fireEvent.click(screen.getByRole("combobox", { name: "Month (UTC)" }));
    fireEvent.click(screen.getByRole("option", { name: "December 2025" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Group by" }));
    fireEvent.click(screen.getByRole("option", { name: "Month" }));
    expect(
      screen.getByRole("combobox", { name: "Year (UTC)" }).textContent,
    ).toContain("2025");
    await waitFor(() =>
      expect(client.requests.filter(isReport).at(-1)?.path).toBe(
        "/v1/usage/report?from=2025-01-01&to=2025-12-31&granularity=month",
      ),
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Year (UTC)" }));
    fireEvent.click(screen.getByRole("option", { name: "2024" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Group by" }));
    fireEvent.click(screen.getByRole("option", { name: "Day" }));
    expect(
      screen.getByRole("combobox", { name: "Month (UTC)" }).textContent,
    ).toContain("December 2024");
    fireEvent.click(screen.getByRole("combobox", { name: "Month (UTC)" }));
    fireEvent.click(screen.getByRole("option", { name: "February 2026" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Group by" }));
    fireEvent.click(screen.getByRole("option", { name: "Month" }));
    expect(
      screen.getByRole("combobox", { name: "Year (UTC)" }).textContent,
    ).toContain("2026");
  });

  it("shows a month whose priced calls all used a retired model as a dash, even with dictation, and a tiny cost as under a cent", async () => {
    renderScreen(
      usageService({
        ...report,
        rows: [
          row("2026-02-02", "a1", "retired", 10, 1, null),
          row("2026-02-02", "a1", "whisper", 0, 0, 0, 30),
        ],
      }),
    );
    expect(await tableRows("Usage per day")).toEqual([
      "DayInput tokensCached inputOutput tokensTotal tokensDictationEst. cost",
      "Mon 2 February10011130 sec—",
    ]);
    expect(
      within(screen.getByLabelText("Period total")).getByText("—"),
    ).toBeTruthy();
    cleanup();
    renderScreen(
      usageService({
        ...report,
        rows: [row("2026-02-02", "a1", "fake-model", 10, 1, 0.000_02)],
      }),
    );
    expect(await tableRows("Usage per Assistant")).toContain(
      "SupportFake Model1001110 sec< $0.01",
    );
    expect(
      within(screen.getByLabelText("Period total")).getByText("< $0.01"),
    ).toBeTruthy();
  });

  it("does not show the refusal of the previous month while the chosen month loads", async () => {
    const january = deferred<Response>();
    const client = usageService(report, (request) => {
      if (request.path.includes("from=2026-02-01")) {
        return json(403, { error: "forbidden" });
      }
      if (request.path.includes("from=2026-01-01")) {
        return january.promise;
      }
      return undefined;
    });
    renderScreen(client);
    const [refusal] = await screen.findAllByRole("alert");
    const message = refusal?.textContent ?? "";
    expect(message).not.toBe("");
    fireEvent.click(screen.getByRole("combobox", { name: "Month (UTC)" }));
    fireEvent.click(screen.getByRole("option", { name: "January 2026" }));
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.getByText("Loading usage report…")).toBeTruthy();
    january.resolve(
      json(200, { ...report, from: "2026-01-01", to: "2026-01-31" }),
    );
    expect(await screen.findByText(/From 1 January 2026/)).toBeTruthy();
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
      "Mon 2 February1,00001001,10012 sec$1.00",
    );
    expect(client.requests.filter(isReport).at(-1)?.path).toBe(
      `/v1/usage/report?from=${from}&to=${to}&granularity=day`,
    );
    late.resolve(json(200, { ...report, rows: [] }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByText("No usage in this period.")).toBeNull();
    const dates = periodDates(monthPeriod(previous?.value ?? ""));
    const period = `From ${dates.start} to ${dates.end} (UTC)`;
    expect(screen.getByLabelText("Period").textContent).toBe(period);
    choose(previous?.label ?? "");
    expect(client.requests.filter(isReport)).toHaveLength(2);
    expect(screen.getByLabelText("Period").textContent).toBe(period);
  });

  it("keeps a chosen month in the options when it leaves the twelve months", () => {
    expect(
      monthOptions("2026-03", "2025-03").map((option) => option.value),
    ).toEqual([
      ...recentMonths("2026-03").map((option) => option.value),
      "2025-03",
    ]);
    expect(monthOptions("2026-03", "2026-01")).toEqual(recentMonths("2026-03"));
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
    expect(screen.getByLabelText("Period").textContent).toContain(
      "1 January 2026",
    );
  });

  it("reads a year once per Refresh when the service's month moves inside it", async () => {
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
    fireEvent.click(screen.getByRole("combobox", { name: "Group by" }));
    fireEvent.click(screen.getByRole("option", { name: "Month" }));
    expect(await screen.findByText(/From 1 January 2026/)).toBeTruthy();
    month = "2026-03";
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(
        client.requests.filter((request) => request.path === "/v1/usage"),
      ).toHaveLength(2),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      client.requests
        .filter(isReport)
        .map((request) => request.path)
        .filter((path) => path.endsWith("granularity=month")),
    ).toEqual([
      "/v1/usage/report?from=2026-01-01&to=2026-12-31&granularity=month",
      "/v1/usage/report?from=2026-01-01&to=2026-12-31&granularity=month",
    ]);
  });

  it("keeps the service's month when a Refresh read of the limit fails, and hides a report of another month while the new one loads", async () => {
    let usageAnswer: Answer = json(200, usage);
    const march = deferred<Response>();
    const client = usageService(report, (request) => {
      if (request.path === "/v1/usage") {
        return usageAnswer;
      }
      if (request.path.includes("from=2026-03-01")) {
        return march.promise;
      }
      return undefined;
    });
    render(
      <RefreshProvider>
        <UsageScreen api={createManagementAPI(client)} />
      </RefreshProvider>,
    );
    await tableRows("Usage per day");
    usageAnswer = { failure: "responseLost" };
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(
      await screen.findByText("The usage could not be loaded."),
    ).toBeTruthy();
    expect(screen.getByLabelText("Period").textContent).toBe(
      "From 1 February 2026 to 28 February 2026 (UTC)",
    );
    expect(
      new Set(client.requests.filter(isReport).map((request) => request.path)),
    ).toEqual(
      new Set([
        "/v1/usage/report?from=2026-02-01&to=2026-02-28&granularity=day",
      ]),
    );
    usageAnswer = json(200, { ...usage, month: "2026-03" });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Loading usage report…")).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: "Month (UTC)" }).textContent,
    ).toBe("March 2026");
    expect(screen.queryByLabelText("Month")).toBeNull();
    march.resolve(
      json(200, { ...report, from: "2026-03-01", to: "2026-03-31" }),
    );
    expect(await screen.findByText(/From 1 March 2026/)).toBeTruthy();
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
    expect(await screen.findAllByText("No usage in this period.")).toHaveLength(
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
      expect(periodDates(monthPeriod("2026-01"))).toEqual({
        start: "1 January 2026",
        end: "31 January 2026",
      });
      expect(periodDates(monthPeriod("2028-02"))).toEqual({
        start: "1 February 2028",
        end: "29 February 2028",
      });
      expect(periodDates(monthPeriod("2026-12"))).toEqual({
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
      expect(bucketLabel("2026-02-02T14:00:00Z", "hour")).toBe(
        "Mon 2 February at 14:00",
      );
      expect(bucketLabel("2026-02-02T00:00:00Z", "hour")).toBe(
        "Mon 2 February at 00:00",
      );
      expect(bucketLabel("2026-01-26", "week")).toBe(
        "Week of Mon 26 January 2026",
      );
      expect(bucketLabel("2026-01-01", "month")).toBe("January 2026");
      expect(bucketLabel("2026-02-02", "day")).toBe("Mon 2 February");
    }
  });

  it("covers a month by hour, day and week, and a whole UTC year by month", () => {
    expect(reportPeriod("hour", "2028-02", "2028")).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
      granularity: "hour",
    });
    expect(reportPeriod("week", "2026-12", "2026")).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
      granularity: "week",
    });
    expect(reportPeriod("month", "2026-12", "2028")).toEqual({
      from: "2028-01-01",
      to: "2028-12-31",
      granularity: "month",
    });
    expect(reportPeriod("day", undefined, "2026")).toBeUndefined();
    expect(reportPeriod("month", "2026-12", undefined)).toBeUndefined();
  });

  it("offers the service's year and the two before it, and keeps a chosen year", () => {
    expect(yearOptions("2026", "2026").map((option) => option.value)).toEqual([
      "2026",
      "2025",
      "2024",
    ]);
    expect(yearOptions("2027", "2024").map((option) => option.label)).toEqual([
      "2027",
      "2026",
      "2025",
      "2024",
    ]);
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
    ).toHaveLength(5);
    expect(screen.queryByText("Deleted Assistant")).toBeNull();
    names.resolve(json(503, { error: "memberAuthUnavailable" }));
    expect(
      await screen.findByText("Assistant gone (name not loaded)"),
    ).toBeTruthy();
    expect(screen.queryByText("Deleted Assistant")).toBeNull();
  });

  it("shows the Organization, the usage group settings or one usage group, as chosen in Show", async () => {
    renderScreen(
      usageService(report, (request) => {
        if (request.path === "/v1/usage-groups/policy") {
          return json(200, { defaultMonthlyTokenLimit: null, required: false });
        }
        if (request.path.startsWith("/v1/usage-groups/")) {
          return json(404, { error: "routeNotFound" });
        }
        return undefined;
      }),
    );
    await screen.findByLabelText("Organization limit");
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(document.activeElement).toBe(
      screen.getByRole("dialog", { name: "Show" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Usage group settings" }),
    );
    expect(
      await screen.findByLabelText("Default monthly limit per group (tokens)"),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Organization limit")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    const field = screen.getByLabelText("Usage group ID");
    fireEvent.submit(field);
    expect(screen.getByLabelText("Usage group ID")).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Open this usage group",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.change(field, { target: { value: "account-7" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Open this usage group" }),
    );
    expect(screen.queryByLabelText("Usage group ID")).toBeNull();
    expect(screen.getByRole("button", { name: "Show" }).textContent).toBe(
      "Group: account-7",
    );
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(
      (screen.getByLabelText("Usage group ID") as HTMLInputElement).value,
    ).toBe("account-7");
    fireEvent.keyDown(screen.getByLabelText("Usage group ID"), {
      key: "Escape",
    });
    expect(screen.queryByLabelText("Usage group ID")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    fireEvent.click(screen.getByRole("button", { name: "Organization" }));
    expect(await screen.findByLabelText("Organization limit")).toBeTruthy();
  });

  it("shows the cached input and the estimated calls of the period, of each day and of each Assistant and model", async () => {
    renderScreen(
      usageService({
        ...report,
        rows: [
          {
            ...row("2026-02-02", "a1", "fake-model", 1_000, 100, 1),
            cachedInputTokens: 400,
            records: 3,
            estimatedRecords: 1,
          },
          {
            ...row("2026-02-03", "a1", "fake-model", 500, 50, 0.5),
            cachedInputTokens: 100,
            records: 2,
            estimatedRecords: 2,
          },
          {
            ...row("2026-02-03", "a1", "fake-other", 1_500, 150, 1),
            cachedInputTokens: 300,
          },
        ],
      }),
    );
    expect(await tableRows("Usage per Assistant")).toEqual([
      "AssistantModelInput tokensCached inputOutput tokensTotal tokensDictationEst. cost",
      "SupportFake Model1,5005001501,650 includes 3 estimated calls0 sec$1.50",
      "SupportFake Other1,5003001501,6500 sec$1.00",
      "SupportAll models3,0008003003,300 includes 3 estimated calls0 sec$2.50",
    ]);
    expect(await tableRows("Usage per day")).toEqual([
      "DayInput tokensCached inputOutput tokensTotal tokensDictationEst. cost",
      "Mon 2 February1,0004001001,100 includes 1 estimated call0 sec$1.00",
      "Tue 3 February2,0004002002,200 includes 2 estimated calls0 sec$1.50",
    ]);
    const total = screen.getByLabelText("Period total");
    expect(
      [...total.querySelectorAll("dt")].map((label) => label.textContent),
    ).toEqual(["Tokens", "Cached input", "Dictation", "Est. cost"]);
    expect(within(total).getByText("3,300")).toBeTruthy();
    expect(within(total).getByText("800")).toBeTruthy();
    expect(
      screen.getByText(
        "Includes 3 estimated calls. An estimated call ended without a usage report, so the service estimated its tokens.",
      ),
    ).toBeTruthy();
  });

  it("shows each capped Assistant's caps, and when the Organization's limit binds first, and no table without caps or from an older service", async () => {
    const capped: Usage = {
      ...usage,
      assistantBudgets: [
        {
          assistantID: "a1",
          day: { limit: 50_000, usedTokens: 12_000, heldTokens: 4_000, remainingTokens: 34_000, resetsAt: "2026-02-11T00:00:00.000Z" },
          month: null,
          concurrentTurns: { limit: 3, running: 1 },
          organizationBindsFirst: true,
        },
      ],
    };
    renderScreen(usageService(report, (request) => {
      if (request.path === "/v1/usage") {
        return json(200, capped);
      }
      return undefined;
    }));
    expect(await tableRows("Assistant caps")).toEqual([
      "AssistantTodayThis monthTurns running",
      "SupportOrganization limit binds firstToday: 12,000 of 50,0004,000 held, 34,000 leftThis month: No capTurns running: 1 of 3",
    ]);
    cleanup();
    const { assistantBudgets, ...older } = capped;
    expect(assistantBudgets).toHaveLength(1);
    renderScreen(usageService(report, (request) => {
      if (request.path === "/v1/usage") {
        return json(200, older);
      }
      return undefined;
    }));
    expect(await screen.findByLabelText("Organization limit")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Assistant caps" })).toBeNull();
  });

  it("names the Assistants whose caps could not be read, by name or else by ID, above the caps that could", async () => {
    const partial: Usage = {
      ...usage,
      assistantBudgets: [],
      unavailableAssistantBudgets: ["a1"],
    };
    renderScreen(usageService(report, (request) => {
      if (request.path === "/v1/usage") {
        return json(200, partial);
      }
      return undefined;
    }));
    expect(
      await screen.findByText(
        "The caps of Support could not be read. Their tokens still count in the totals above.",
      ),
    ).toBeTruthy();
    cleanup();
    renderScreen(usageService(report, (request) => {
      if (request.path === "/v1/usage") {
        return json(200, partial);
      }
      if (request.path === "/v1/assistants") {
        return json(500, { error: "storedDataIntegrity" });
      }
      return undefined;
    }));
    expect(
      await screen.findByText(
        "The caps of Assistant a1 (name not loaded) could not be read. Their tokens still count in the totals above.",
      ),
    ).toBeTruthy();
  });

  it("says when there is no usage in the month", async () => {
    renderScreen(usageService({ ...report, rows: [] }));
    expect(await screen.findAllByText("No usage in this period.")).toHaveLength(
      2,
    );
  });

  it("shows a period with only dictation as not priced", async () => {
    renderScreen(
      usageService({
        ...report,
        rows: report.rows.filter((entry) => entry.modelID === "whisper"),
      }),
    );
    const total = await screen.findByLabelText("Period total");
    expect(await within(total).findByText("Not priced")).toBeTruthy();
    expect(within(total).getByText("12 sec")).toBeTruthy();
  });

  it("shows clip and realtime dictation of one Assistant on the rows of their own models", async () => {
    renderScreen(
      usageService({
        ...report,
        rows: [
          row("2026-02-02", "a1", "whisper-large-v3", 0, 0, 0, 12),
          row("2026-02-02", "a1", "voxtral-mini-4b-realtime", 0, 0, 0, 95),
        ],
      }),
    );
    expect(await tableRows("Usage per Assistant")).toEqual([
      expect.stringContaining("Assistant"),
      expect.stringMatching(/^Supportvoxtral-mini-4b-realtime.*95 sec/),
      expect.stringMatching(/^Supportwhisper-large-v3.*12 sec/),
      expect.stringMatching(/^SupportAll models.*107 sec/),
    ]);
    expect(
      screen.getByText(/Each dictation shows under the model that transcribed it/),
    ).toBeTruthy();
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
    await screen.findByLabelText("Period");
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

  it("offers only real months while the service's month loads", async () => {
    renderScreen(
      usageService(report, (request) => {
        if (request.path === "/v1/usage") {
          return deferred<Response>().promise;
        }
        return undefined;
      }),
    );
    fireEvent.click(await screen.findByRole("combobox", { name: "Month (UTC)" }));
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(recentMonths(currentMonth()).map((option) => option.label));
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
    expect(await screen.findByText("Loading usage…")).toBeTruthy();
    expect(screen.getByText("Loading usage report…")).toBeTruthy();
    expect(
      [...view.container.querySelectorAll(".period-grid dt")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["Tokens", "Cached input", "Dictation", "Est. cost"]);
    view.unmount();
    pending.resolve(json(200, usage));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByRole("table")).toBeNull();
  });
});
