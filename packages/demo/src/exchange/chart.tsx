/* The candle chart, drawn as plain SVG. What the assistant draws (levels, a scenario) is amber; the market is green and red. */
import { useEffect, useRef, useState } from "react";
import { averageSeries, candlesOf, rangeSessions } from "./market.js";
import type { Market } from "./market.js";

// The chart is drawn one to one: its box is 540 high with a border, and as wide as the column gives it.
const height = 538;
const firstWidth = 782;
const axis = 64;
const top = 16;
const bottom = 24;
export const averageColors: Record<number, string> = { 20: "#7aa7ff", 50: "#c79bff" };

function points(pairs: [number, number][]): string {
  return pairs.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}

function candleClass(open: number, close: number): string {
  if (close >= open) {
    return "candle up";
  }
  return "candle down";
}

export function Chart({ market }: { market: Market }) {
  const box = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(firstWidth);

  useEffect(() => {
    const element = box.current;
    if (!element) {
      return undefined;
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) {
        setWidth(entry.contentRect.width);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const all = candlesOf(market.symbol);
  const sessions = rangeSessions[market.range];
  const first = all.length - sessions;
  const visible = all.slice(first);
  const levels = market.levels[market.symbol] ?? [];
  const scenario = market.scenarios[market.symbol];
  const alerts = market.alerts.filter((alert) => alert.symbol === market.symbol && !alert.triggered);
  const position = market.positions[market.symbol];
  const last = visible.at(-1)?.close ?? 0;

  // Room on the right for the future: as far as the scenario reaches, or a little air.
  const ahead = Math.max(4, ...(scenario?.points.map((point) => point.sessionsAhead + 2) ?? []));
  const slot = (width - axis) / (sessions + ahead);
  const x = (index: number) => (index + 0.5) * slot;

  const prices = [...visible.flatMap((candle) => [candle.high, candle.low]), ...levels.map((level) => level.price), ...(scenario?.points.map((point) => point.price) ?? []), ...alerts.map((alert) => alert.price)];
  const high = Math.max(...prices);
  const low = Math.min(...prices);
  const pad = (high - low) * 0.06 || 1;
  const y = (price: number) => top + ((high + pad - price) / (high - low + 2 * pad)) * (height - top - bottom);

  const grid = [0, 1, 2, 3, 4].map((step) => low + ((high - low) * step) / 4);
  const scenarioPath: [number, number][] = [[x(sessions - 1), y(last)], ...(scenario?.points.map((point): [number, number] => [x(sessions - 1 + point.sessionsAhead), y(point.price)]) ?? [])];
  const scenarioEnd = scenarioPath.at(-1) ?? [0, 0];

  return (
    <svg ref={box} className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${market.symbol} candle chart, ${market.range}`}>
      {grid.map((price) => (
        <g key={price}>
          <line className="gridLine" x1={0} x2={width - axis} y1={y(price)} y2={y(price)} />
          <text className="axisText" x={width - axis + 12} y={y(price) + 4}>
            {price.toFixed(2)}
          </text>
        </g>
      ))}
      <line className="nowLine" x1={x(sessions - 1) + slot / 2} x2={x(sessions - 1) + slot / 2} y1={top} y2={height - bottom} />
      <text className="axisText" x={x(sessions - 1) + slot / 2 + 6} y={height - 8}>
        ahead →
      </text>

      {visible.map((candle, index) => (
        <g key={index} className={candleClass(candle.open, candle.close)}>
          <line x1={x(index)} x2={x(index)} y1={y(candle.high)} y2={y(candle.low)} />
          <rect x={x(index) - slot * 0.285} width={slot * 0.57} rx={1} y={y(Math.max(candle.open, candle.close))} height={Math.max(1, Math.abs(y(candle.open) - y(candle.close)))} />
        </g>
      ))}

      {market.averages.map((length) => (
        <polyline
          key={length}
          className="average"
          stroke={averageColors[length]}
          points={points(
            averageSeries(all, length)
              .slice(first)
              .flatMap((value, index): [number, number][] => {
                if (value === undefined) {
                  return [];
                }
                return [[x(index), y(value)]];
              }),
          )}
        />
      ))}

      {position && position.averagePrice > low && position.averagePrice < high && (
        <g className="positionLine">
          <line x1={0} x2={width - axis} y1={y(position.averagePrice)} y2={y(position.averagePrice)} />
          <text x={6} y={y(position.averagePrice) - 5}>
            your average {position.averagePrice.toFixed(2)}
          </text>
        </g>
      )}

      {alerts.map((alert) => (
        <g key={alert.id} className="alertLine">
          <line x1={0} x2={width - axis} y1={y(alert.price)} y2={y(alert.price)} />
          <text x={width - axis - 6} y={y(alert.price) - 5} textAnchor="end">
            alert {alert.direction} {alert.price.toFixed(2)}
          </text>
        </g>
      ))}

      {levels.map((level) => (
        <g key={`${level.price}:${level.label}`} className={`level level-${level.kind}`}>
          <line x1={0} x2={width - axis} y1={y(level.price)} y2={y(level.price)} />
          <text x={6} y={y(level.price) - 6}>
            {level.label} · {level.price.toFixed(2)}
          </text>
        </g>
      ))}

      {/* Keyed by the scenario itself, so a price tick does not replay the drawing animation. */}
      {scenario && (
        <g key={JSON.stringify(scenario)} className="scenario">
          <polyline pathLength={1} points={points(scenarioPath)} />
          <circle cx={scenarioEnd[0]} cy={scenarioEnd[1]} r={4} />
          <text x={scenarioEnd[0] - 8} y={scenarioEnd[1] - 10} textAnchor="end">
            {scenario.label}
          </text>
        </g>
      )}

      <g className="lastPrice">
        <line x1={0} x2={width - axis} y1={y(last)} y2={y(last)} />
        <rect x={width - axis + 2} y={y(last) - 10.5} width={56} height={21} rx={4} />
        <text x={width - axis + 10} y={y(last) + 4}>
          {last.toFixed(2)}
        </text>
      </g>
    </svg>
  );
}
