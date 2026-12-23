import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HeaderAssistant } from "../examples/guidePanels.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the HeaderAssistant example", () => {
  it("mounts the provider on the first open, keeps it mounted while hidden, and starts closed again for the next End User", () => {
    const fetchCalls = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", fetchCalls);
    const { container, rerender } = render(<HeaderAssistant endUserID="ada" assistantID="a" />);
    const button = () => screen.getByRole("button", { name: "Ask the assistant" });
    expect(container.querySelector("textarea")).toBeNull();
    act(() => {
      button().click();
    });
    expect(container.querySelector("div:not([hidden]) textarea")).not.toBeNull();
    act(() => {
      button().click();
    });
    expect(container.querySelector("div[hidden] textarea")).not.toBeNull();
    rerender(<HeaderAssistant endUserID="grace" assistantID="a" />);
    expect(container.querySelector("textarea")).toBeNull();
  });
});
