import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { ToolHandler } from "@usewisp/embed-sdk/toolRound";

export interface ToolRegistry {
  register: (name: string, handler: { current: ToolHandler }) => () => void;
  attach: (client: AssistantClient) => void;
  detach: () => void;
}

interface Registered {
  token: object;
  handler: { current: ToolHandler };
}

/*
 * Keeps one Client Tool per name for the mounted components, each served on
 * the current client by one dispatcher that calls the latest handler. A name
 * mounted twice throws; a component's cleanup removes only its own
 * registration, never a later one under the same name.
 */
export function createToolRegistry(): ToolRegistry {
  const registered = new Map<string, Registered>();
  let client: AssistantClient | undefined;
  const dispatcher =
    (name: string): ToolHandler =>
    (args, context) => {
      const entry = registered.get(name);
      if (!entry) {
        throw new Error(`No component handles the Client Tool "${name}" any more`);
      }
      return entry.handler.current(args, context);
    };
  return {
    register: (name, handler) => {
      if (registered.has(name)) {
        throw new Error(`The Client Tool "${name}" is already registered by another mounted component`);
      }
      const token = {};
      registered.set(name, { token, handler });
      client?.registerTool(name, dispatcher(name));
      return () => {
        if (registered.get(name)?.token !== token) {
          return;
        }
        registered.delete(name);
        client?.unregisterTool(name);
      };
    },
    attach: (next) => {
      client = next;
      for (const name of registered.keys()) {
        next.registerTool(name, dispatcher(name));
      }
    },
    detach: () => {
      client = undefined;
    },
  };
}
