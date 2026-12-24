import { isToolName, maxToolText, toolCardOf } from "../shared/messages.js";
import type { Locale } from "../shared/locale.js";
import type { LoaderMessage, PanelMessage, ToolCardContent, ToolEdits } from "../shared/messages.js";
import { toolViewOf } from "../shared/toolView.js";
import { withThumbnails } from "./thumbnails.js";

type Arguments = Record<string, unknown>;

/*
 * A function of the site that the Assistant may ask for. With card, run
 * waits for the End User: the panel shows the card first, and run starts
 * only once they confirm it, with the contact they typed there and with what
 * they changed on the rows that the card declared editable. card itself must
 * change nothing. The model reads what run returns, never the contact. With
 * view, the panel also shows what it returns, such as products to choose from
 * or what was done with a way back; an image is given by its address. locale
 * is the language of the panel.
 */
export interface SiteTool {
  card?: (args: Arguments, shown: { locale: Locale }) => ToolCardContent | Promise<ToolCardContent>;
  run: (args: Arguments, given: { contact: string; locale: Locale }) => unknown;
  view?: (result: unknown, shown: { args: Arguments; locale: Locale }) => unknown;
}

type ToolMessage = Extract<PanelMessage, { kind: "tool" | "toolConfirm" | "toolStop" }>;

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message.slice(0, 500);
  }
  return "The site could not do it.";
}

function allowedEdits(card: ToolCardContent, edits: ToolEdits): ToolEdits {
  const editable = new Set(card.rows.filter((row) => row.editable).map((row) => row.name));
  return Object.fromEntries(Object.entries(edits).filter(([name]) => editable.has(name)));
}

/** builtIn are the tools of the script itself, which a site can replace. */
export function createSiteTools(send: (message: LoaderMessage) => void, locale: Locale, builtIn: Record<string, SiteTool> = {}) {
  const tools = new Map<string, SiteTool>(Object.entries(builtIn));
  const waiting = new Map<number, (contact: string, edits: ToolEdits) => void>();
  let panel = 0;
  const announce = () => send({ kind: "tools", names: [...tools.keys()] });
  const replyTo = (asking: number) => (message: LoaderMessage) => {
    if (asking === panel) {
      send(message);
    }
  };
  const viewOf = async (tool: SiteTool, result: unknown, args: Arguments) => {
    try {
      return toolViewOf(await withThumbnails(await tool.view?.(result, { args, locale })));
    } catch {
      return undefined;
    }
  };
  const answer = async (requestID: number, reply: (message: LoaderMessage) => void, tool: SiteTool, args: Arguments, contact = "") => {
    try {
      const result = await tool.run(args, { contact, locale });
      const text = JSON.stringify(result ?? null);
      if (text.length > maxToolText) {
        throw new Error("The answer of the site is too long. Ask for less.");
      }
      reply({ kind: "toolResult", requestID, ok: true, text, view: await viewOf(tool, result, args) });
    } catch (error) {
      reply({ kind: "toolResult", requestID, ok: false, text: messageOf(error) });
    }
  };
  const start = async (requestID: number, tool: SiteTool, args: Arguments) => {
    const asking = panel;
    const reply = replyTo(asking);
    if (!tool.card) {
      await answer(requestID, reply, tool, args);
      return;
    }
    try {
      const card = toolCardOf(await tool.card(args, { locale }));
      if (!card) {
        throw new Error("The site gave no card for this action.");
      }
      if (asking !== panel) {
        return;
      }
      waiting.set(requestID, (contact, edits) => void answer(requestID, reply, tool, { ...args, ...allowedEdits(card, edits) }, contact));
      reply({ kind: "toolCard", requestID, card });
    } catch (error) {
      reply({ kind: "toolResult", requestID, ok: false, text: messageOf(error) });
    }
  };
  return {
    announce,
    /** Forgets the calls of a panel that went away, so that none of its answers reaches the next one. */
    leave: (): void => {
      panel += 1;
      waiting.clear();
    },
    register: (name: string, tool: SiteTool): void => {
      if (!isToolName(name) || typeof tool?.run !== "function") {
        throw new TypeError("Wisp.registerTool needs a name and { run }");
      }
      tools.set(name, tool);
      announce();
    },
    receive: (message: ToolMessage): void => {
      if (message.kind === "toolConfirm") {
        const run = waiting.get(message.requestID);
        waiting.delete(message.requestID);
        run?.(message.contact, message.edits);
        return;
      }
      if (message.kind === "toolStop") {
        waiting.delete(message.requestID);
        return;
      }
      const tool = tools.get(message.name);
      if (!tool) {
        send({ kind: "toolResult", requestID: message.requestID, ok: false, text: "This page has no such tool." });
        return;
      }
      void start(message.requestID, tool, JSON.parse(message.text) as Arguments);
    },
  };
}
