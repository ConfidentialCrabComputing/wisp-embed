import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import {
  bucketLabel,
  bucketSums,
  bucketTick,
  costCell,
  count,
  estimatedLabel,
  seconds,
} from "./usageSums.js";
import type { Granularity, PeriodRows, UsageSum } from "./usageSums.js";

type ChartValue = "tokens" | "costUSD";

interface ChartPoint extends UsageSum {
  tokens: number;
}

const chartValues: { value: ChartValue; label: string }[] = [
  { value: "tokens", label: "Tokens" },
  { value: "costUSD", label: "Est. cost" },
];

const compact = new Intl.NumberFormat("en", { notation: "compact" });

const usd = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

const axisText = { fill: "#6b6965", fontSize: 12 };

function axisValue(value: ChartValue, amount: number): string {
  if (value === "tokens") {
    return compact.format(amount);
  }
  return usd.format(amount);
}

function BucketTooltip({
  granularity,
  point,
}: {
  granularity: Granularity;
  point: ChartPoint | undefined;
}) {
  if (point === undefined) {
    return null;
  }
  const figures = [
    { label: "tokens", value: count.format(point.tokens) },
    { label: "input", value: count.format(point.inputTokens) },
    { label: "cached input", value: count.format(point.cachedInputTokens) },
    { label: "output", value: count.format(point.outputTokens) },
    { label: "dictation", value: seconds.format(point.dictatedSeconds) },
    { label: "est. cost", value: costCell(point) },
  ];
  if (point.estimatedRecords > 0) {
    figures.push({
      label: estimatedLabel(point.estimatedRecords),
      value: count.format(point.estimatedRecords),
    });
  }
  return (
    <div className="chart-tooltip">
      <p>{bucketLabel(point.key, granularity)}</p>
      <dl>
        {figures.map((figure) => (
          <div key={figure.label}>
            <dd>{figure.value}</dd>
            <dt>{figure.label}</dt>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function UsageChart({ report }: { report: PeriodRows }) {
  const [value, setValue] = useState<ChartValue>("tokens");
  if (report.rows.length === 0) {
    return null;
  }
  const points = new Map<string, ChartPoint>();
  for (const sum of bucketSums(report)) {
    points.set(sum.key, { ...sum, tokens: sum.inputTokens + sum.outputTokens });
  }
  let ticks: string[] | undefined;
  if (report.granularity === "hour") {
    ticks = [...points.keys()].filter((key) => key.endsWith("T00:00:00Z"));
  }
  return (
    <figure className="usage-chart">
      <div className="chart-switch" role="group" aria-label="Chart value">
        {chartValues.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={value === option.value}
            onClick={() => setValue(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <BarChart
        data={[...points.values()]}
        responsive
        style={{ width: "100%", height: 240 }}
        margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
      >
        <CartesianGrid vertical={false} stroke="#e4e3df" />
        <XAxis
          dataKey="key"
          ticks={ticks}
          tickFormatter={(bucket: string) =>
            bucketTick(bucket, report.granularity)
          }
          tick={axisText}
          tickLine={false}
          axisLine={{ stroke: "#d6d4cf" }}
          minTickGap={24}
        />
        <YAxis
          width="auto"
          niceTicks="snap125"
          tickFormatter={(amount: number) => axisValue(value, amount)}
          tick={axisText}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip
          cursor={{ fill: "#edece8" }}
          isAnimationActive={false}
          content={({ active, label }) => {
            if (!active) {
              return null;
            }
            return (
              <BucketTooltip
                granularity={report.granularity}
                point={points.get(String(label))}
              />
            );
          }}
        />
        <Bar
          dataKey={value}
          fill="#c97f12"
          activeBar={{ fill: "#a86a0e" }}
          radius={[4, 4, 0, 0]}
          maxBarSize={24}
          isAnimationActive={false}
        />
      </BarChart>
    </figure>
  );
}
