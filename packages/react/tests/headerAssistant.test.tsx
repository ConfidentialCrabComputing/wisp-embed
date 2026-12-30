import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HeaderAssistant } from "../examples/guidePanels.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the HeaderAssistant example", () => {
  it("mounts the provider on the first open, keeps it mounted while hidden, and starts closed again for the next End User", async () => {
    const fetchCalls = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", fetchCalls);
    const { container, rerender } = render(<HeaderAssistant endUserID="ada" assistantID="a" />);
    const button = () => screen.getByRole("button", { name: "Ask the assistant" });
    const textarea = () => container.querySelector("textarea");
    expect(textarea()).toBeNull();
    expect(fetchCalls).not.toHaveBeenCalled();
    act(() => {
      button().click();
    });
    expect(textarea()?.closest("[hidden]")).toBeNull();
    await waitFor(() => expect(fetchCalls).toHaveBeenCalledWith("/api/wisp/session-token", expect.anything()));
    act(() => {
      button().click();
    });
    expect(textarea()).not.toBeNull();
    expect([textarea()?.closest("[hidden]") === null, button().getAttribute("aria-expanded"), fetchCalls.mock.calls.length]).toEqual([false, "false", 1]);
    rerender(<HeaderAssistant endUserID="grace" assistantID="a" />);
    expect(textarea()).toBeNull();
  });
});
