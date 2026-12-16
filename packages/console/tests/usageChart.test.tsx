import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageReport } from "../src/managementAPI.js";
import { UsageChart } from "../src/usageChart.js";

class StillResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const report: UsageReport = {
  from: "2026-02-01",
  to: "2026-02-03",
  granularity: "day",
  organization: {
    inputTokens: 1200,
    cachedInputTokens: 0,
    outputTokens: 300,
    dictatedSeconds: 4,
    records: 2,
    estimatedRecords: 0,
    unpricedRecords: 0,
    costUSD: 0.75,
  },
  rows: [
    {
      bucket: "2026-02-02",
      assistantID: "assistant",
      modelID: "model",
      inputTokens: 1200,
      cachedInputTokens: 0,
      outputTokens: 300,
      dictatedSeconds: 4,
      records: 2,
      estimatedRecords: 0,
      unpricedRecords: 0,
      costUSD: 0.75,
    },
  ],
};

function bars(container: HTMLElement): Element[] {
  return [...container.querySelectorAll(".recharts-bar-rectangle path")];
}

function axisLabels(container: HTMLElement, axis: string): string[] {
  return [
    ...container.querySelectorAll(
      `.recharts-${axis}-tick-labels .recharts-cartesian-axis-tick-value`,
    ),
  ].map((tick) => tick.textContent ?? "");
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StillResizeObserver);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(240);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("UsageChart", () => {
  it("puts every day of the period on the axis and draws the days with usage", () => {
    const { container } = render(<UsageChart report={report} />);
    expect(bars(container)).toHaveLength(1);
    expect(axisLabels(container, "xAxis")).toEqual(["1 Feb", "2 Feb", "3 Feb"]);
    expect(axisLabels(container, "yAxis").at(-1)).toMatch(/K$/);
  });

  it("draws no chart for a period without usage", () => {
    const { container } = render(
      <UsageChart report={{ ...report, rows: [] }} />,
    );
    expect(container.querySelector(".usage-chart")).toBeNull();
  });

  it("switches the bars between tokens and the estimated cost", () => {
    const { container } = render(<UsageChart report={report} />);
    const tokens = screen.getByRole("button", { name: "Tokens" });
    const cost = screen.getByRole("button", { name: "Est. cost" });
    expect(tokens.getAttribute("aria-pressed")).toBe("true");
    expect(cost.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(cost);
    expect(cost.getAttribute("aria-pressed")).toBe("true");
    expect(tokens.getAttribute("aria-pressed")).toBe("false");
    expect(axisLabels(container, "yAxis").at(-1)).toMatch(/^\$\d+\.\d\d$/);
  });

  it("keeps the cost axis readable below one cent", () => {
    const { container } = render(
      <UsageChart
        report={{
          ...report,
          rows: report.rows.map((entry) => ({ ...entry, costUSD: 0.004 })),
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Est. cost" }));
    const ticks = axisLabels(container, "yAxis");
    expect(ticks[0]).toBe("$0.00");
    expect(new Set(ticks).size).toBe(ticks.length);
    expect(ticks.at(-1)).toMatch(/^\$0\.00\d$/);
  });

  it("keeps the cost axis readable between one and ten cents", () => {
    const { container } = render(
      <UsageChart
        report={{
          ...report,
          rows: report.rows.map((entry) => ({ ...entry, costUSD: 0.02 })),
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Est. cost" }));
    const ticks = axisLabels(container, "yAxis");
    expect(new Set(ticks).size).toBe(ticks.length);
    expect(ticks).toContain("$0.015");
  });

  it("keeps the cost axis readable below a hundredth of a cent", () => {
    const { container } = render(
      <UsageChart
        report={{
          ...report,
          rows: report.rows.map((entry) => ({ ...entry, costUSD: 0.00002 })),
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Est. cost" }));
    const ticks = axisLabels(container, "yAxis");
    expect(ticks[0]).toBe("$0.00");
    expect(new Set(ticks).size).toBe(ticks.length);
    expect(ticks.at(-1)).toMatch(/^\$0\.0000\d+$/);
  });

  it("shows the figures of a bucket in the tooltip from the keyboard", () => {
    const { container } = render(<UsageChart report={report} />);
    const surface = container.querySelector(".recharts-surface");
    if (!(surface instanceof SVGElement)) {
      throw new Error("The chart has no surface");
    }
    fireEvent.focus(surface);
    fireEvent.keyDown(surface, { key: "ArrowRight" });
    const tooltip = container.querySelector(".chart-tooltip");
    expect(tooltip?.textContent).toBe(
      "Mon 2 February1,500tokens1,200input0cached input300output4 secdictation$0.75est. cost",
    );
  });

  it("shows the cached input and the estimated calls of a bucket in the tooltip", () => {
    const [first] = report.rows;
    if (first === undefined) {
      throw new Error("The report has no row");
    }
    const { container } = render(
      <UsageChart
        report={{
          ...report,
          rows: [{ ...first, cachedInputTokens: 800, estimatedRecords: 2 }],
        }}
      />,
    );
    const surface = container.querySelector(".recharts-surface");
    if (!(surface instanceof SVGElement)) {
      throw new Error("The chart has no surface");
    }
    fireEvent.focus(surface);
    fireEvent.keyDown(surface, { key: "ArrowRight" });
    expect(container.querySelector(".chart-tooltip")?.textContent).toBe(
      "Mon 2 February1,500tokens1,200input800cached input300output4 secdictation$0.75est. cost2estimated calls",
    );
  });
});
