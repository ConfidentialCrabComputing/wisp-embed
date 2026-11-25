import { describe, expect, it, vi } from "vitest";
import { abortable } from "../../src/channelService.js";

describe("an abortable step", () => {
  it("still observes work started under a signal that was already aborted, so its failure is never unhandled", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const controller = new AbortController();
    controller.abort(new Error("stopped"));
    await expect(abortable(Promise.reject(new Error("work failed")), controller.signal)).rejects.toThrow("stopped");
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("settles with the work when the signal never aborts", async () => {
    expect(await abortable(Promise.resolve(42), new AbortController().signal)).toBe(42);
  });
});
