import { parameters } from "../pack.js";
import type { PackTool, ToolLevel } from "../pack.js";

const action = { type: "string", maxLength: 120, description: "The name of the action, exactly as readActions gives it" };
const input = { type: "object", description: "The input of the action, as its input schema describes it. An empty object when it takes none", additionalProperties: true };

/*
 * The tools that reach what a back office declares by itself, such as the
 * actions of the extensions of a WordPress. The Assistant searches for an
 * action, then reads with it or prepares its card. What is allowed is
 * decided there, by its owner.
 */
export const actionTools: PackTool<ToolLevel>[] = [
  { name: "readActions", level: "read", description: "Finds what the software of this back office lets you read and do beyond your other tools: delivery, reviews, booking, contacts, courses, forms, pages, comments, statistics and more. Call it before you say that you cannot read or do something. Give the words of the task in English, such as \"cancel appointment\". The first ones found say how to call them.", parameters: parameters({ search: { type: "string", maxLength: 120 } }) },
  { name: "useAction", level: "read", description: "Reads with an action whose level is read.", parameters: parameters({ action, input }) },
  { name: "proposeAction", level: "change", description: "Prepares a card with an action whose level is needsApproval. Give only the values that the person asked for or that you read, with the IDs that you read.", parameters: parameters({ action, input }) },
];

export const actionRules = `- What the other tools cannot do, look for with readActions before you say that it cannot be done. Then read with useAction, or prepare the card with proposeAction. Take each ID from a read: never guess one.
- When nothing fits, search once more with other words, such as the name of the extension. Then say what is missing, and that the owner can turn actions on, on the Wisp page.
- [hidden] stands for a name, a contact or a private note that you may not see. The person sees it on their screen and on the card. Never write [hidden] back, and speak of the thing by its date, its service or its number instead.`;
