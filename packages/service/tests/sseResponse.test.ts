import { describe, expect, it, vi } from "vitest";
import { sseResponse } from "../src/turnEvents.js";
import type { Send } from "../src/turnEvents.js";

describe("the event stream of a Turn", () => {
  it("tells once that the browser left when the reader cancels", async () => {
    const left = vi.fn();
    let send: Send = () => undefined;
    let finish: () => void = () => undefined;
    const response = sseResponse(async (given) => {
      send = given;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    }, left);
    const reader = response.body?.getReader();
    send({ kind: "text.delta", text: "a" });
    await reader?.read();
    await reader?.cancel();
    send({ kind: "text.delta", text: "b" });
    send({ kind: "text.delta", text: "c" });
    await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(1));
    finish();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(left).toHaveBeenCalledTimes(1);
  });

  it("tells that the browser left when it cancels before reading the opening comment line", async () => {
    const left = vi.fn();
    let finish: () => void = () => undefined;
    const response = sseResponse(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    }, left);
    await response.body?.cancel();
    await vi.waitFor(() => expect(left).toHaveBeenCalledTimes(1));
    finish();
  });

  it("detaches a reader that falls 2 MB behind without telling that the browser left", async () => {
    const left = vi.fn();
    const response = sseResponse(async (send) => {
      for (let index = 0; index < 40; index += 1) {
        send({ kind: "text.delta", text: "x".repeat(64 * 1024) });
      }
    }, left);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(left).not.toHaveBeenCalled();
  });
});
