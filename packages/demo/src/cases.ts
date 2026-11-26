/*
 * The demo's cases: one made-up product each, with an Embed Assistant inside.
 * The key names the case to the page's backend (config and Session Tokens)
 * and picks its picture on the main page.
 */
export interface DemoCase {
  key: string;
  path: string;
  title: string;
  kind: string;
  line: string;
  /* A function of the case's page, shown on its picture as the call the brain makes. */
  call: string;
}

export const cases: DemoCase[] = [
  {
    key: "robot",
    path: "/robot.html",
    title: "The robot",
    kind: "No chat at all",
    line: "Give it a goal. The brain gets there by calling six functions of the page.",
    call: 'moveTo("blue key")',
  },
  {
    key: "exchange",
    path: "/exchange.html",
    title: "Northbook",
    kind: "The chat drives the screen",
    line: "Ask about a chart. The assistant draws on it, sets alerts and places orders you approve.",
    call: "drawLevels(HELX)",
  },
  {
    key: "tallyfox",
    path: "/tallyfox.html",
    title: "Tallyfox",
    kind: "An in-app chat",
    line: "An assistant inside an invoicing app. It reads the page and acts with your approval.",
    call: "sendPaymentReminder()",
  },
];
