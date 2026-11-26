/*
 * Northbook's market and account, in the page's memory: a made-up exchange
 * with five instruments. Nothing here knows about a model. The functions that
 * change something throw an Error with the reason when they refuse.
 */
import { useSyncExternalStore } from "react";

export interface Candle {
  open: number;
  high: number;
  low: number;
  close: number;
}

export type Range = "1M" | "3M" | "6M";
export const ranges: Range[] = ["1M", "3M", "6M"];
export const rangeSessions: Record<Range, number> = { "1M": 22, "3M": 66, "6M": 132 };
export const averageLengths = [20, 50];

export interface Level {
  price: number;
  label: string;
  kind: "support" | "resistance" | "note";
}

export interface Scenario {
  label: string;
  points: { sessionsAhead: number; price: number }[];
}

export interface Alert {
  id: number;
  symbol: string;
  direction: "above" | "below";
  price: number;
  triggered: boolean;
}

export interface Position {
  quantity: number;
  averagePrice: number;
}

export interface Fill {
  id: number;
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  price: number;
}

export interface Market {
  candles: Record<string, Candle[]>;
  symbol: string;
  range: Range;
  averages: number[];
  levels: Record<string, Level[]>;
  scenarios: Record<string, Scenario>;
  alerts: Alert[];
  cash: number;
  positions: Record<string, Position>;
  fills: Fill[];
  notices: string[];
}

export const instruments = [
  { symbol: "HELX", name: "Helix Robotics", start: 96, drift: 0.003, swing: 0.021, seed: 11 },
  { symbol: "ORCA", name: "Orca Shipping", start: 44, drift: -0.001, swing: 0.016, seed: 23 },
  { symbol: "VOLT", name: "Voltaic Grid", start: 71, drift: 0.0015, swing: 0.013, seed: 37 },
  { symbol: "SAFR", name: "Saffron Foods", start: 29, drift: -0.0015, swing: 0.018, seed: 41 },
  { symbol: "QNTM", name: "Quantum Rail", start: 255, drift: 0.002, swing: 0.027, seed: 59 },
];

const symbols = instruments.map((instrument) => instrument.symbol);

function cents(value: number): number {
  return Math.round(value * 100) / 100;
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function history(instrument: (typeof instruments)[number]): Candle[] {
  const random = seeded(instrument.seed);
  const candles: Candle[] = [];
  let close = instrument.start;
  for (let session = 0; session < rangeSessions["6M"]; session += 1) {
    const open = close * (1 + (random() - 0.5) * instrument.swing * 0.4);
    close = open * (1 + instrument.drift + (random() - 0.5) * 2 * instrument.swing);
    const high = Math.max(open, close) * (1 + random() * instrument.swing * 0.5);
    const low = Math.min(open, close) * (1 - random() * instrument.swing * 0.5);
    candles.push({ open: cents(open), high: cents(high), low: cents(low), close: cents(close) });
  }
  return candles;
}

export function createMarket(): Market {
  const candles: Record<string, Candle[]> = {};
  for (const instrument of instruments) {
    candles[instrument.symbol] = history(instrument);
  }
  return {
    candles,
    symbol: "HELX",
    range: "3M",
    averages: [20],
    levels: {},
    scenarios: {},
    alerts: [],
    cash: 25_000,
    positions: { HELX: { quantity: 40, averagePrice: 118.4 }, SAFR: { quantity: 300, averagePrice: 27.9 } },
    fills: [],
    notices: [],
  };
}

let market = createMarket();
let nextID = 1;
const listeners = new Set<() => void>();

function update(change: Partial<Market>): void {
  market = { ...market, ...change };
  listeners.forEach((listener) => listener());
}

export function getMarket(): Market {
  return market;
}

export function resetMarket(): void {
  nextID = 1;
  update(createMarket());
}

export function useMarket(): Market {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getMarket);
}

/* The instrument's symbol as Northbook writes it, or an Error that lists the real ones. */
export function knownSymbol(value: unknown): string {
  const symbol = String(value).trim().toUpperCase();
  if (!symbols.includes(symbol)) {
    throw new Error(`There is no instrument "${String(value)}" on Northbook. The instruments are ${symbols.join(", ")}.`);
  }
  return symbol;
}

export function candlesOf(symbol: string): Candle[] {
  return market.candles[symbol] ?? [];
}

export function lastPrice(symbol: string): number {
  return candlesOf(symbol).at(-1)?.close ?? 0;
}

/* The moving average of the closes, one value per session; undefined until there are `length` sessions. */
export function averageSeries(candles: Candle[], length: number): (number | undefined)[] {
  let sum = 0;
  return candles.map((candle, index) => {
    sum += candle.close;
    if (index >= length) {
      sum -= candles[index - length]?.close ?? 0;
    }
    if (index < length - 1) {
      return undefined;
    }
    return cents(sum / length);
  });
}

function percent(from: number, to: number): number {
  return Math.round((to / from - 1) * 10_000) / 100;
}

export function dayChange(symbol: string): number {
  const candles = candlesOf(symbol);
  return percent(candles.at(-2)?.close ?? 1, lastPrice(symbol));
}

/* What the assistant reads: every instrument's price, and the numbers of one of them. */
export function marketSnapshot(symbol = market.symbol): Record<string, unknown> {
  const all = candlesOf(symbol);
  const visible = all.slice(-rangeSessions[market.range]);
  return {
    note: "Northbook is a made-up exchange for a demo. One candle is one session.",
    instruments: instruments.map((instrument) => ({
      symbol: instrument.symbol,
      name: instrument.name,
      price: lastPrice(instrument.symbol),
      dayChangePercent: dayChange(instrument.symbol),
    })),
    chartOnScreen: { symbol: market.symbol, range: market.range, movingAverages: market.averages },
    detail: {
      symbol,
      range: market.range,
      last: lastPrice(symbol),
      rangeHigh: Math.max(...visible.map((candle) => candle.high)),
      rangeLow: Math.min(...visible.map((candle) => candle.low)),
      rangeChangePercent: percent(visible[0]?.open ?? 1, lastPrice(symbol)),
      movingAverage20: averageSeries(all, 20).at(-1),
      movingAverage50: averageSeries(all, 50).at(-1),
      last30Closes: all.slice(-30).map((candle) => candle.close),
      levelsDrawn: market.levels[symbol] ?? [],
    },
  };
}

export function showChart(symbol: string, range?: Range, averages?: number[]): Record<string, unknown> {
  update({ symbol, range: range ?? market.range, averages: averages ?? market.averages });
  return { symbol, range: market.range, movingAverages: market.averages, last: lastPrice(symbol) };
}

function positivePrice(value: unknown): number {
  const price = Number(value);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`"${String(value)}" is not a price.`);
  }
  return cents(price);
}

export function drawLevels(symbol: string, levels: Level[]): Record<string, unknown> {
  if (levels.length === 0 || levels.length > 6) {
    throw new Error("Draw between 1 and 6 levels at a time.");
  }
  const drawn = levels.map((level) => ({ ...level, price: positivePrice(level.price) }));
  update({ symbol, levels: { ...market.levels, [symbol]: drawn } });
  return { symbol, drawn: drawn.length, last: lastPrice(symbol) };
}

export function showScenario(symbol: string, scenario: Scenario): Record<string, unknown> {
  if (scenario.points.length === 0 || scenario.points.length > 8) {
    throw new Error("A scenario has between 1 and 8 points.");
  }
  const points = scenario.points.map((point) => ({ sessionsAhead: Math.round(Number(point.sessionsAhead)), price: positivePrice(point.price) })).sort((a, b) => a.sessionsAhead - b.sessionsAhead);
  if (points.some((point) => !(point.sessionsAhead >= 1 && point.sessionsAhead <= 30))) {
    throw new Error("A scenario reaches between 1 and 30 sessions ahead.");
  }
  update({ symbol, scenarios: { ...market.scenarios, [symbol]: { label: scenario.label, points } } });
  return { symbol, shown: scenario.label, from: lastPrice(symbol) };
}

export function clearDrawings(): Record<string, unknown> {
  update({ levels: {}, scenarios: {} });
  return { cleared: true };
}

export function setAlert(symbol: string, direction: Alert["direction"], value: unknown): Alert {
  const price = positivePrice(value);
  const last = lastPrice(symbol);
  if (direction === "above" && last >= price) {
    throw new Error(`${symbol} is already above ${price}: the last price is ${last}.`);
  }
  if (direction === "below" && last <= price) {
    throw new Error(`${symbol} is already below ${price}: the last price is ${last}.`);
  }
  const alert: Alert = { id: nextID, symbol, direction, price, triggered: false };
  nextID += 1;
  update({ alerts: [...market.alerts, alert] });
  return alert;
}

export function removeAlert(id: number): void {
  update({ alerts: market.alerts.filter((alert) => alert.id !== id) });
}

export function portfolio(): Record<string, unknown> {
  const positions = Object.entries(market.positions).map(([symbol, position]) => {
    const price = lastPrice(symbol);
    return {
      symbol,
      quantity: position.quantity,
      averagePrice: position.averagePrice,
      price,
      marketValue: cents(position.quantity * price),
      profit: cents(position.quantity * (price - position.averagePrice)),
      profitPercent: percent(position.averagePrice, price),
    };
  });
  const invested = positions.reduce((sum, position) => sum + position.marketValue, 0);
  return { currency: "USD", cash: market.cash, positions, total: cents(market.cash + invested), alerts: market.alerts };
}

export interface OrderRequest {
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
}

/* The order as it would fill now, or an Error with the reason it cannot. */
export function quoteOrder(order: OrderRequest): OrderRequest & { price: number; total: number } {
  if (!Number.isInteger(order.quantity) || order.quantity <= 0) {
    throw new Error("The quantity is a whole number of shares above zero.");
  }
  const price = lastPrice(order.symbol);
  const total = cents(order.quantity * price);
  const held = market.positions[order.symbol]?.quantity ?? 0;
  if (order.side === "buy" && total > market.cash) {
    throw new Error(`Not enough cash: ${order.quantity} ${order.symbol} cost ${total} USD and the account has ${market.cash} USD.`);
  }
  if (order.side === "sell" && order.quantity > held) {
    throw new Error(`Not enough shares: the account holds ${held} ${order.symbol}.`);
  }
  return { ...order, price, total };
}

/* Fills a market order at the last price. */
export function fillOrder(order: OrderRequest): Fill {
  const quote = quoteOrder(order);
  let positions = { ...market.positions };
  const held = positions[order.symbol] ?? { quantity: 0, averagePrice: 0 };
  let cash = market.cash;
  if (order.side === "buy") {
    const quantity = held.quantity + order.quantity;
    positions[order.symbol] = { quantity, averagePrice: cents((held.quantity * held.averagePrice + quote.total) / quantity) };
    cash -= quote.total;
  } else {
    positions[order.symbol] = { ...held, quantity: held.quantity - order.quantity };
    cash += quote.total;
  }
  positions = Object.fromEntries(Object.entries(positions).filter(([, position]) => position.quantity > 0));
  const fill: Fill = { id: nextID, symbol: order.symbol, side: order.side, quantity: order.quantity, price: quote.price };
  nextID += 1;
  update({ positions, cash: cents(cash), fills: [fill, ...market.fills] });
  return fill;
}

export function dismissNotice(): void {
  update({ notices: market.notices.slice(1) });
}

/* One beat of the live market: every last price moves a little, and alerts that are crossed fire. */
export function tick(random: () => number = Math.random): void {
  const candles = { ...market.candles };
  for (const instrument of instruments) {
    const series = [...candlesOf(instrument.symbol)];
    const last = series.at(-1);
    if (last) {
      const close = cents(last.close * (1 + (random() - 0.5) * instrument.swing * 0.25));
      series[series.length - 1] = { ...last, close, high: Math.max(last.high, close), low: Math.min(last.low, close) };
      candles[instrument.symbol] = series;
    }
  }
  const notices = [...market.notices];
  const alerts = market.alerts.map((alert) => {
    const price = candles[alert.symbol]?.at(-1)?.close ?? 0;
    const crossed = (alert.direction === "above" && price >= alert.price) || (alert.direction === "below" && price <= alert.price);
    if (alert.triggered || !crossed) {
      return alert;
    }
    notices.push(`Alert: ${alert.symbol} is ${alert.direction} ${alert.price} (now ${price})`);
    return { ...alert, triggered: true };
  });
  update({ candles, alerts, notices });
}
