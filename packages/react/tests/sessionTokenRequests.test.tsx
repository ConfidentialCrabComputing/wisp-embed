import { act, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { ConversationProvider } from "../src/conversationProvider.js";
import { useConversation } from "../src/useConversation.js";
import { useConversationClientTool } from "../src/useConversationClientTool.js";
import { useConversationControls } from "../src/useConversationControls.js";
import { useConversationStatus } from "../src/useConversationStatus.js";
import { useDictation } from "../src/useDictation.js";
import { fakeService } from "./helpers.js";
import type { FakeService } from "./helpers.js";

function Launcher() {
  useConversationControls();
  useConversationClientTool("lookUpOrder", () => "shipped");
  useDictation();
  const { status } = useConversationStatus();
  return <p>{status}</p>;
}

function Panel() {
  const { capabilities } = useConversation();
  return <p>{String(capabilities?.maxMessageBytes ?? "no capabilities")}</p>;
}

function Provider({ service, getSessionToken, children }: { service: FakeService; getSessionToken: () => Promise<{ token: string; expiresIn: number }>; children: ReactNode }) {
  return (
    <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" getSessionToken={getSessionToken} fetch={service.fetch} verification="off">
      {children}
    </ConversationProvider>
  );
}

function OpenOnFirstClick({ service, getSessionToken }: { service: FakeService; getSessionToken: () => Promise<{ token: string; expiresIn: number }> }) {
  const [opened, setOpened] = useState(false);
  if (!opened) {
    return (
      <button type="button" onClick={() => setOpened(true)}>
        Ask the assistant
      </button>
    );
  }
  return (
    <Provider service={service} getSessionToken={getSessionToken}>
      <Panel />
    </Provider>
  );
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe("Session Token requests of the React hooks", () => {
  it("asks for no Session Token for the provider, the status, the controls, a Client Tool or dictation, and asks for one when useConversation() mounts", async () => {
    const service = fakeService();
    const outerFetch = vi.fn(service.fetch);
    service.fetch = outerFetch;
    const getSessionToken = vi.fn(async () => ({ token: "wst_test", expiresIn: 900 }));
    const { rerender } = render(
      <Provider service={service} getSessionToken={getSessionToken}>
        <Launcher />
      </Provider>,
    );
    await settle();
    expect([getSessionToken.mock.calls.length, outerFetch.mock.calls.length, service.requests]).toEqual([0, 0, []]);
    rerender(
      <Provider service={service} getSessionToken={getSessionToken}>
        <Launcher />
        <Panel />
      </Provider>,
    );
    await waitFor(() => expect(screen.getByText("16384")).toBeTruthy());
    expect([getSessionToken.mock.calls.length, service.requests.map((request) => request.path)]).toEqual([1, ["/v1/assistants/a/capabilities"]]);
  });

  it("asks for no Session Token before the first open when the provider mounts on that open", async () => {
    const service = fakeService();
    const getSessionToken = vi.fn(async () => ({ token: "wst_test", expiresIn: 900 }));
    render(<OpenOnFirstClick service={service} getSessionToken={getSessionToken} />);
    await settle();
    expect(getSessionToken).not.toHaveBeenCalled();
    act(() => {
      screen.getByRole("button", { name: "Ask the assistant" }).click();
    });
    await waitFor(() => expect(screen.getByText("16384")).toBeTruthy());
    expect(getSessionToken).toHaveBeenCalledTimes(1);
  });
});
