import { parameters } from "../pack.js";
import type { PackTool, ToolLevel } from "../pack.js";

const messageID = { type: "string", maxLength: 120, description: "The ID given by readMessages" };

/** Opens a screen of the back office. screens gives what each one shows, by the key that the back office knows it by. more names what a screen shows one of. */
export function openScreenTool(screens: Record<string, string>, more: Record<string, unknown> = {}): PackTool<ToolLevel> {
  const screen = { type: "string", enum: Object.keys(screens), description: Object.entries(screens).map(([key, shown]) => `${key}: ${shown}`).join("; ") };
  return { name: "openScreen", level: "act", description: "Opens a screen for the person, once your answer is finished. Call it when they ask to see, open or go to something, or when the rest can only be done there. This conversation stays open.", parameters: parameters({ screen, ...more }, ["screen"]) };
}

/** What every example business does with the messages that its changes leave behind. */
export const messageTools: PackTool<ToolLevel>[] = [
  { name: "readMessages", level: "read", description: "Reads the messages that wait for a person: drafts that were kept, calls to make, and e-mails that did not leave. Never a contact.", parameters: parameters() },
  { name: "markCalled", level: "change", description: "Prepares marking a call as made, for a message whose state is toCall.", parameters: parameters({ messageID }) },
  { name: "sendAgain", level: "change", description: "Prepares sending an e-mail that did not leave again, for a message whose state is failed.", parameters: parameters({ messageID }) },
  { name: "dropMessage", level: "change", description: "Prepares dismissing an e-mail that did not leave, for a message whose state is failed.", parameters: parameters({ messageID }) },
];
