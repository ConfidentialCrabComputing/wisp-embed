import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, providerFor } from "./helpers.js";

const verdict = vi.hoisted(() => ({ failed: false, listeners: new Set<() => void>() }));

vi.mock("@usewisp/embed-sdk/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@usewisp/embed-sdk/client")>();
  return {
    ...original,
    createAssistantClient: (options: Parameters<typeof original.createAssistantClient>[0]) => {
      const client = original.createAssistantClient(options);
      return {
        ...client,
        dictation: client.dictation,
        getStatus: () => {
          if (verdict.failed) {
            return { state: "attestationFailed" as const };
          }
          return client.getStatus();
        },
        subscribeStatus: (listener: () => void) => {
          verdict.listeners.add(listener);
          const unsubscribe = client.subscribeStatus(listener);
          return () => {
            verdict.listeners.delete(listener);
            unsubscribe();
          };
        },
      };
    },
  };
});

describe("a failed verification seen through the hooks", () => {
  it("stays attestation_failed after later operations succeed", async () => {
    const service = fakeService();
    service.turns.push(() => sse([started("t1"), { kind: "text.delta", text: "Hi" }, { kind: "turn.completed" }]));
    service.reads.push(() => json(record([])));
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      verdict.failed = true;
      for (const listener of verdict.listeners) {
        listener();
      }
    });
    expect(result.current.status).toBe("attestation_failed");
    act(() => {
      result.current.startSession();
    });
    await act(async () => {
      expect(await result.current.sendUserMessage("Hi")).toMatchObject({ status: "completed" });
    });
    expect(result.current.status).toBe("attestation_failed");
  });
});
