import { toolViewOf } from "../shared/toolView.js";
import type { ToolView } from "../shared/toolView.js";
import { tabMemory } from "../shared/tabMemory.js";

const viewsKey = "wispViews";
const mostKept = 12;

/** What a tool showed where it was called. after is what came of the last button pressed on one of its items. */
export interface KeptView {
  conversationID: string;
  callID: string;
  view: ToolView;
  after?: ToolView;
}

function isPlaced(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && typeof (value as KeptView).conversationID === "string" && typeof (value as KeptView).callID === "string";
}

export function readViews(): KeptView[] {
  try {
    const kept: unknown = JSON.parse(tabMemory.read(viewsKey) ?? "[]");
    return [kept].flat().filter(isPlaced).flatMap(({ conversationID, callID, view, after }) => {
      const shown = toolViewOf(view);
      return (shown && [{ conversationID: String(conversationID), callID: String(callID), view: shown, after: toolViewOf(after) }]) || [];
    });
  } catch {
    return [];
  }
}

export function writeViews(views: KeptView[]): KeptView[] {
  const kept = views.slice(-mostKept);
  tabMemory.write(viewsKey, JSON.stringify(kept));
  return kept;
}
