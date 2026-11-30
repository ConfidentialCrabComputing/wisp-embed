import { describe, expect, it, vi } from "vitest";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { ToolHandler } from "@usewisp/embed-sdk/toolRound";
import { createToolRegistry } from "../src/toolRegistry.js";

function fakeClient() {
  const handlers = new Map<string, ToolHandler>();
  const client = { registerTool: vi.fn((name: string, handler: ToolHandler) => handlers.set(name, handler)), unregisterTool: vi.fn((name: string) => handlers.delete(name)) } as unknown as AssistantClient;
  return { client, handlers };
}

describe("the Client Tool registry", () => {
  it("keeps a later registration when an earlier one's cleanup runs late, and serves every name again on a new client", async () => {
    const registry = createToolRegistry();
    const first = fakeClient();
    registry.attach(first.client);
    const signal = new AbortController().signal;
    const cleanupA = registry.register("getBalance", { current: () => "a" });
    cleanupA();
    const cleanupB = registry.register("getBalance", { current: () => "b" });
    cleanupA();
    expect(await first.handlers.get("getBalance")?.({}, { signal })).toBe("b");
    registry.detach();
    const second = fakeClient();
    registry.attach(second.client);
    expect(await second.handlers.get("getBalance")?.({}, { signal })).toBe("b");
    cleanupB();
    expect(second.handlers.has("getBalance")).toBe(false);
    expect(() => first.handlers.get("getBalance")?.({}, { signal })).toThrow("No component handles");
  });
});
