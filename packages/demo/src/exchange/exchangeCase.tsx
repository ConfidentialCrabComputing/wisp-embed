/* What Northbook gives the chat widget: the handlers of its Client Tools, how their calls look in the chat, and the texts. */
import type { ToolCard } from "@usewisp/embed-react/conversationStore";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { ToolDeclined } from "@usewisp/embed-sdk/toolRound";
import { askConfirmation } from "../assistant/confirmations.js";
import type { CardView, WidgetCase } from "../assistant/widgetCase.js";
import { averageLengths, clearDrawings, drawLevels, fillOrder, knownSymbol, lastPrice, marketSnapshot, portfolio, quoteOrder, ranges, setAlert, showChart, showScenario } from "./market.js";
import type { Level, OrderRequest } from "./market.js";

export function usd(amount: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
}

function orderOf(args: Record<string, unknown>): OrderRequest {
  let side: OrderRequest["side"] = "buy";
  if (args.side === "sell") {
    side = "sell";
  }
  return { symbol: knownSymbol(args.symbol), side, quantity: Number(args.quantity) };
}

/* The model's arguments are untyped JSON: read a list of objects from them, whatever came. */
function listOf(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null);
}

function levelOf(item: Record<string, unknown>): Level {
  const kind = (["support", "resistance", "note"] as const).find((candidate) => candidate === item.kind) ?? "note";
  return { price: Number(item.price), label: String(item.label ?? "").slice(0, 28), kind };
}

function orderKey(order: OrderRequest): string {
  return `${order.side}:${order.symbol}:${order.quantity}`;
}

function ExchangeTools(): null {
  useConversationClientTool("getMarket", (args) => {
    if (args.symbol === undefined) {
      return marketSnapshot();
    }
    return marketSnapshot(knownSymbol(args.symbol));
  });
  useConversationClientTool("showChart", (args) => {
    const range = ranges.find((candidate) => candidate === args.range);
    let averages: number[] | undefined;
    if (Array.isArray(args.movingAverages)) {
      averages = averageLengths.filter((length) => (args.movingAverages as unknown[]).includes(length));
    }
    return showChart(knownSymbol(args.symbol), range, averages);
  });
  useConversationClientTool("drawLevels", (args) => drawLevels(knownSymbol(args.symbol), listOf(args.levels).map(levelOf)));
  useConversationClientTool("showScenario", (args) => showScenario(knownSymbol(args.symbol), { label: String(args.label), points: listOf(args.points).map((point) => ({ sessionsAhead: Number(point.sessionsAhead), price: Number(point.price) })) }));
  useConversationClientTool("clearDrawings", () => clearDrawings());
  useConversationClientTool("setAlert", (args) => {
    let direction: "above" | "below" = "above";
    if (args.direction === "below") {
      direction = "below";
    }
    return setAlert(knownSymbol(args.symbol), direction, args.price);
  });
  useConversationClientTool("getPortfolio", () => portfolio());
  useConversationClientTool("placeOrder", async (args, { signal }) => {
    const order = orderOf(args);
    quoteOrder(order);
    showChart(order.symbol);
    const approved = await askConfirmation(orderKey(order), signal);
    if (!approved) {
      throw new ToolDeclined();
    }
    return fillOrder(order);
  });
  return null;
}

function orderView(card: ToolCard): CardView {
  const side = String(card.arguments.side ?? "buy");
  const quantity = Number(card.arguments.quantity);
  const symbol = String(card.arguments.symbol ?? "");
  const price = lastPrice(symbol);
  const view: CardView = {
    title: "Market order",
    detail: `Waiting: ${side} ${quantity} ${symbol}…`,
    confirmation: {
      key: `${side}:${symbol}:${quantity}`,
      title: `Place this ${side} order?`,
      rows: [
        ["Order", `${side} ${quantity} ${symbol}`],
        ["Type", "market"],
        ["Price", `about ${usd(price)}`],
        ["Total", `about ${usd(quantity * price)}`],
      ],
      action: "Place order",
    },
  };
  if (card.outcome?.status === "ok") {
    const fill = card.outcome.result as { price?: number };
    view.title = "Order filled";
    view.detail = `${side} ${quantity} ${symbol} at ${usd(fill.price ?? price)}`;
  }
  if (card.outcome?.status === "declined") {
    view.title = "Order declined";
    view.detail = `${side} ${quantity} ${symbol} · nothing was traded`;
  }
  return view;
}

function describe(card: ToolCard): CardView | undefined {
  const symbol = String(card.arguments.symbol ?? "");
  const levels = (card.arguments.levels as unknown[] | undefined)?.length ?? 0;
  const views: Record<string, CardView> = {
    getMarket: { title: "Read the market", detail: `Prices and ${symbol || "the chart on screen"} read from this page` },
    showChart: { title: "Changed the chart", detail: `${symbol} ${String(card.arguments.range ?? "")}`.trim() },
    drawLevels: { title: "Drew levels", detail: `${levels} on ${symbol}` },
    showScenario: { title: "Drew a scenario", detail: `${symbol} · ${String(card.arguments.label ?? "")}` },
    clearDrawings: { title: "Cleared the drawings", detail: "Levels and scenarios removed" },
    setAlert: { title: "Set an alert", detail: `${symbol} ${String(card.arguments.direction ?? "")} ${String(card.arguments.price ?? "")}` },
    getPortfolio: { title: "Read the account", detail: "Cash, positions and alerts read from this page" },
  };
  if (card.name === "placeOrder") {
    return orderView(card);
  }
  return views[card.name];
}

export const exchangeCase: WidgetCase = {
  product: "Northbook",
  title: "Northbook Assistant",
  welcomeTitle: "Ask, and watch the chart.",
  welcomeText: "I read this terminal's prices and your account, draw on the chart, set alerts, and prepare orders you approve.",
  placeholder: "Ask about a chart or a trade…",
  docked: true,
  dark: true,
  Tools: ExchangeTools,
  // No Contextual Update here: the assistant changes the chart itself, and getMarket tells it which chart is on screen.
  useShared: () => undefined,
  suggestions: () => ["Where are the key levels on this chart?", "What could happen to QNTM over the next month?", "How is my portfolio doing?", "Alert me if SAFR drops 5% from here", "Buy 10 VOLT"],
  describe,
};
