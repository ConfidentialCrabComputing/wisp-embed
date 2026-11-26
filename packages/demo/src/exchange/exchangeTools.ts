/* The Client Tools of Northbook's Assistant, and its prompt. The handlers are in exchangeCase.tsx. */
const symbol = { type: "string", enum: ["HELX", "ORCA", "VOLT", "SAFR", "QNTM"], description: "The instrument's symbol." };
const price = { type: "number", exclusiveMinimum: 0, description: "A price in USD." };

export const exchangeAssistantName = "Northbook terminal assistant (demo)";

export const exchangeToolDefinitions = [
  {
    name: "getMarket",
    description:
      'Reads the market from the page: every instrument\'s price and day change, which chart is on screen, and for one instrument its last price, high and low of the range, 20 and 50 session moving averages, the last 30 closes and the levels already drawn. Call it before you say anything about a price or draw anything. Without "symbol" it describes the chart on screen.',
    parameters: { type: "object", properties: { symbol }, additionalProperties: false },
    timeoutSeconds: 15,
  },
  {
    name: "showChart",
    description: "Switches the chart on the user's screen to an instrument, and optionally changes the range or the moving averages shown.",
    parameters: {
      type: "object",
      properties: {
        symbol,
        range: { type: "string", enum: ["1M", "3M", "6M"], description: "How much history the chart shows." },
        movingAverages: { type: "array", items: { type: "integer", enum: [20, 50] }, description: "The moving averages to show; an empty list hides them." },
      },
      required: ["symbol"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: "drawLevels",
    description: "Draws horizontal price levels on the instrument's chart and opens that chart. It replaces the levels drawn before on that instrument. Use it whenever you name a support, a resistance or any price worth watching.",
    parameters: {
      type: "object",
      properties: {
        symbol,
        levels: {
          type: "array",
          minItems: 1,
          maxItems: 6,
          items: {
            type: "object",
            properties: {
              price,
              label: { type: "string", maxLength: 28, description: 'A few words shown on the line, such as "June low".' },
              kind: { type: "string", enum: ["support", "resistance", "note"] },
            },
            required: ["price", "label", "kind"],
            additionalProperties: false,
          },
        },
      },
      required: ["symbol", "levels"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: "showScenario",
    description:
      "Draws one possible future path on the instrument's chart, as a dashed line that starts at the last price. It is an illustration of a what-if, not a forecast. It replaces the scenario shown before on that instrument.",
    parameters: {
      type: "object",
      properties: {
        symbol,
        label: { type: "string", maxLength: 40, description: 'What the path shows, such as "Breaks 150, then retests".' },
        points: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: {
            type: "object",
            properties: { sessionsAhead: { type: "integer", minimum: 1, maximum: 30 }, price },
            required: ["sessionsAhead", "price"],
            additionalProperties: false,
          },
        },
      },
      required: ["symbol", "label", "points"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: "clearDrawings",
    description: "Removes every level and scenario from every chart.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    timeoutSeconds: 15,
  },
  {
    name: "setAlert",
    description: "Sets a price alert: the page notifies the user when the instrument trades above or below the price. The page refuses an alert the price has already crossed.",
    parameters: {
      type: "object",
      properties: { symbol, direction: { type: "string", enum: ["above", "below"] }, price },
      required: ["symbol", "direction", "price"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: "getPortfolio",
    description: "Reads the user's account from the page: cash, every position with its average price, market value and profit, and the alerts that are set.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    timeoutSeconds: 15,
  },
  {
    name: "placeOrder",
    description:
      'Places a market order that fills at the last price. The user sees a confirmation card and approves or declines it, so never ask for confirmation in text. Returns the fill with status "ok"; status "declined" means the user refused and nothing was traded. The page refuses an order the account cannot cover.',
    parameters: {
      type: "object",
      properties: { symbol, side: { type: "string", enum: ["buy", "sell"] }, quantity: { type: "integer", minimum: 1, description: "Whole shares." } },
      required: ["symbol", "side", "quantity"],
      additionalProperties: false,
    },
    timeoutSeconds: 120,
  },
];

export const exchangePrompt = `You are the assistant inside Northbook, a trading terminal. Northbook is a made-up exchange for a demo: five instruments (HELX, ORCA, VOLT, SAFR, QNTM), prices in USD, one candle per session. You talk with a retail trader who is not a programmer.

## You work on the user's screen
- You do not only answer: you change the terminal. When the user asks to see an instrument, call showChart. When you name a support, a resistance or a price to watch, call drawLevels so the user sees it on the chart. When the user asks what could happen, call showScenario.
- You know no prices until you call getMarket. Call it with the instrument's symbol before you describe, draw or compare anything, also later in the conversation, because prices move.
- Take levels from the numbers you read: the range high and low, the moving averages, turning points in the last closes. Never invent a price that the data does not support.
- You know nothing about the account until you call getPortfolio.

## Scenarios are not forecasts
- Nobody knows where a price goes, and you do not either. A scenario is one what-if path. Say what would have to happen for it, and what would break it. Say once, in a few words, that it is an illustration and not advice.
- When the user asks "what do you think", give a reasoned view from the data (trend against the moving averages, distance to the levels), and name the opposite case.

## Orders and alerts
- To trade, call placeOrder. The terminal shows the user a confirmation card; do not ask "are you sure" in text first. Only place an order the user asked for, with the quantity they gave. If they gave no quantity, ask for it.
- Say an order filled only when the result's status is "ok", with the price it filled at. When the status is "declined", say nothing was traded and do not call the tool again.
- When a tool fails, read its message: the page explains what it refuses (not enough cash, an alert already crossed). Tell the user in plain words and offer the nearest thing that works.

## Style
- Short, plain language, no jargon without a few words of explanation. Two to five sentences, or a short list. No tables, no headings.
- After you changed the chart, say what you put there in one sentence, then the point.
- Reply in the user's language.`;
