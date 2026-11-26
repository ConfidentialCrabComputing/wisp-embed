/*
 * The demo's cases: one made-up product each, with an Embed Assistant inside.
 * The key names the case to the page's backend (config and Session Tokens).
 */
export interface DemoCase {
  key: string;
  path: string;
  title: string;
  kind: string;
  text: string;
  shows: string[];
}

export const cases: DemoCase[] = [
  {
    key: "robot",
    path: "/robot.html",
    title: "The robot and its functions",
    kind: "A game · no chat at all",
    text: "A robot in a room of keys, doors and crates. The page has six ordinary functions; the brain in the enclave reaches your goal by calling them. Switch one off and it has to find another way.",
    shows: ["Client Tools as the whole interface", "The SDK without a widget", "A goal by voice"],
  },
  {
    key: "tallyfox",
    path: "/tallyfox.html",
    title: "Tallyfox",
    kind: "An invoicing app · in-app chat",
    text: "The assistant reads the invoices on the page, prepares payment reminders the user approves, and answers from the product's help center.",
    shows: ["Reads the page's own data", "Actions behind a confirmation card", "Knowledge Base answers", "Images and history"],
  },
];
