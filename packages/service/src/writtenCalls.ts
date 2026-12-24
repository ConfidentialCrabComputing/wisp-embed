import type { ClientTool } from "./assistantDocument.js";

const opening = "<tool_call>";
const block = /<tool_call>([^]*?)(?:<\/tool_call>|$)/g;
const named = /^\s*<function=([\w-]+)>([^]*?)(?:<\/function>)?\s*$/;
const parameter = /<parameter=([\w-]+)>\n?([^]*?)\n?<\/parameter>/g;

export interface WrittenCall {
  name: string;
  arguments: string;
}

function valueOf(written: string, schema: unknown): unknown {
  const { type } = (schema ?? {}) as { type?: unknown };
  if (type === "string") {
    return written;
  }
  try {
    return JSON.parse(written) as unknown;
  } catch {
    return written;
  }
}

function callOf(written: string, tools: ReadonlyMap<string, ClientTool>): WrittenCall | undefined {
  const [, name = "", body = ""] = named.exec(written) ?? [];
  const tool = tools.get(name);
  if (tool) {
    const { properties = {} } = tool.parameters as { properties?: Record<string, unknown> };
    const given = [...body.matchAll(parameter)].map(([, key = "", value = ""]) => [key, valueOf(value, properties[key])]);
    return { name, arguments: JSON.stringify(Object.fromEntries(given)) };
  }
  try {
    const call = JSON.parse(written) as { name?: unknown; arguments?: unknown };
    if (typeof call.name === "string" && tools.has(call.name)) {
      return { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/*
 * Some models now and then write a Client Tool call as text, in the format
 * they were trained on, instead of sending it as a call. This holds back
 * what follows the opening mark, so that no End User reads it, and gives the
 * calls at the end. Text that holds the mark without a call to an offered
 * Client Tool is only text, and comes back whole.
 */
export function createWrittenCalls(offered: readonly ClientTool[]) {
  const tools = new Map(offered.map((tool) => [tool.name, tool]));
  let held = "";
  return {
    /** Takes a piece of the reply and gives what can be shown now. */
    pass: (text: string): string => {
      if (tools.size === 0) {
        return text;
      }
      held += text;
      const at = held.indexOf(opening);
      let keepFrom = at;
      if (at === -1) {
        const start = held.lastIndexOf("<");
        keepFrom = held.length;
        if (start !== -1 && opening.startsWith(held.slice(start))) {
          keepFrom = start;
        }
      }
      const shown = held.slice(0, keepFrom);
      held = held.slice(keepFrom);
      return shown;
    },
    /** What was held at the end: calls to run, or text to show after all. */
    finish: (): { calls: WrittenCall[]; text: string } => {
      const written = [...held.matchAll(block)].map(([, inner = ""]) => callOf(inner, tools));
      const calls = written.filter((call) => call !== undefined);
      if (calls.length === 0 || calls.length < written.length) {
        return { calls: [], text: held };
      }
      return { calls, text: "" };
    },
  };
}
