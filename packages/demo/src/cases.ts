/*
 * The demo's cases: one made-up product each, with an Embed Assistant inside.
 * The key names the case to the page's backend (config and Session Tokens)
 * and picks its picture on the main page.
 */
import { casesOrigin } from "./site.js";

export interface DemoCase {
  key: string;
  path: string;
  title: string;
  kind: string;
  line: string;
}

export const cases: DemoCase[] = [
  {
    key: "exchange",
    path: `${casesOrigin}/exchange.html`,
    title: "Northbook",
    kind: "The chat drives the screen",
    line: "Ask about a chart. The assistant draws on it, sets alerts and places orders you approve.",
  },
  {
    key: "clinic",
    path: `${casesOrigin}/clinic.html`,
    title: "Juniper Health",
    kind: "Private by design",
    line: "A patient portal. The assistant explains your lab results, reads a photo and books a visit you approve.",
  },
  {
    key: "hr",
    path: `${casesOrigin}/hr.html`,
    title: "Fernhill People",
    kind: "It knows who is asking",
    line: "An employee portal. Same question, different answer: by office, role and time in the company.",
  },
  {
    key: "tallyfox",
    path: `${casesOrigin}/tallyfox.html`,
    title: "Tallyfox",
    kind: "An in-app chat",
    line: "An assistant inside an invoicing app. It reads the page and acts with your approval.",
  },
  {
    key: "robot",
    path: `${casesOrigin}/robot.html`,
    title: "The robot",
    kind: "No chat at all",
    line: "Give it a goal. The brain gets there by calling six functions of the page.",
  },
];
