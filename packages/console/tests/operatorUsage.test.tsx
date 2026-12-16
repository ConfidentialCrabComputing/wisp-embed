import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createOperatorAPI } from "../src/operatorAPI.js";
import {
  currentMonth,
  OperatorUsageScreen,
} from "../src/operatorUsageScreen.js";
import { fakeClient, json } from "./fixtures.js";

afterEach(() => {
  cleanup();
});

const organizations = [
  {
    organizationID: "o1",
    name: "Northbook",
    monthlyTokenLimit: 10,
    clerkOrganizationID: null,
    createdAt: "2026-11-01T00:00:00.000Z",
  },
];

const row = {
  organizationID: "o1",
  assistantID: "a1",
  modelID: "qwen",
  inputTokens: 1200,
  cachedInputTokens: 200,
  outputTokens: 300,
  dictatedSeconds: 0,
  records: 4,
  estimatedRecords: 1,
};
const dictationRow = {
  ...row,
  assistantID: "a3",
  modelID: "whisper",
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  dictatedSeconds: 7.4,
  records: 2,
  estimatedRecords: 0,
};

describe("the Operator usage", () => {
  it("reads the current UTC month, names each Organization and reads another month on change", async () => {
    const client = fakeClient((request) => {
      if (request.path === "/v1/operator/organizations") {
        return json(200, { organizations });
      }
      return json(200, {
        month: "x",
        rows: [
          row,
          { ...row, organizationID: "gone", assistantID: "a2" },
          dictationRow,
        ],
      });
    });
    render(<OperatorUsageScreen api={createOperatorAPI(client)} />);
    const table = within(
      await screen.findByRole("table", { name: "Usage per Organization" }),
    );
    const cellsOf = (index: number) =>
      [...(table.getAllByRole("row")[index]?.querySelectorAll("td") ?? [])].map(
        (cell) => cell.textContent,
      );
    expect(cellsOf(1)).toEqual([
      "Northbook",
      "a1",
      "qwen",
      "1,200",
      "200",
      "300",
      "0 s",
      "4 (1 estimated)",
    ]);
    expect(cellsOf(2)[0]).toBe("gone");
    expect(
      screen.getByText(
        /A record is one model call, one clip dictation, or the part of a realtime dictation in one clock hour/,
      ),
    ).toBeTruthy();
    expect(cellsOf(3)).toEqual([
      "Northbook",
      "a3",
      "whisper",
      "0",
      "0",
      "0",
      "7.4 s",
      "2",
    ]);
    expect(client.requests.map((request) => request.path)).toContain(
      `/v1/operator/usage?month=${currentMonth()}`,
    );
    fireEvent.change(screen.getByLabelText("Month (UTC)"), {
      target: { value: "2026-10" },
    });
    await screen.findByRole("table");
    expect(client.requests.at(-1)?.path).toBe(
      "/v1/operator/usage?month=2026-10",
    );
  });

  it("says when a month has no usage, and explains a refusal", async () => {
    render(
      <OperatorUsageScreen
        api={createOperatorAPI(
          fakeClient(() =>
            json(200, { month: "2026-11", rows: [], organizations: [] }),
          ),
        )}
      />,
    );
    expect(await screen.findByText("No usage in this month.")).toBeTruthy();
    cleanup();
    render(
      <OperatorUsageScreen
        api={createOperatorAPI(
          fakeClient(() => json(503, { error: "memberAuthUnavailable" })),
        )}
      />,
    );
    expect(
      (await screen.findAllByRole("alert"))
        .map((alert) => alert.textContent)
        .join(" "),
    ).toMatch(/Sign-in verification is unavailable/);
  });

  it("warns when the Organization names cannot be loaded, and shows the IDs", async () => {
    const client = fakeClient((request) => {
      if (request.path === "/v1/operator/organizations") {
        return json(503, { error: "memberAuthUnavailable" });
      }
      return json(200, { month: "x", rows: [row] });
    });
    render(<OperatorUsageScreen api={createOperatorAPI(client)} />);
    const table = within(
      await screen.findByRole("table", { name: "Usage per Organization" }),
    );
    expect(table.getAllByRole("row")[1]?.querySelector("td")?.textContent).toBe(
      "o1",
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /names could not be loaded/,
    );
  });

  it("writes the month in UTC", () => {
    expect(currentMonth(new Date("2026-11-30T23:30:00-05:00"))).toBe("2026-12");
  });
});
