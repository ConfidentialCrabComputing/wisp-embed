import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { disconnectAddress, disconnectedAddress, parseDisconnectRequest, readSiteRequest } from "../src/connectRequest.js";
import { DisconnectScreen } from "../src/disconnectScreen.js";
import { assistantOf, connectedBefore, disconnectRequest, fakeAPI, installationOf, staffID } from "./connectHarness.js";

const written = (changes: object) => new URL(disconnectAddress("https://console.example", { ...disconnectRequest, ...changes })).search;

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", `/disconnect${written({})}`);
});

afterEach(cleanup);

function show(initial = connectedBefore()) {
  const fake = fakeAPI(initial);
  const leave = vi.fn();
  render(<DisconnectScreen api={fake.asAPI} leave={leave} />);
  return { ...fake, leave };
}

const confirm = async (name = "Disconnect North Street") => fireEvent.click(await screen.findByRole("button", { name }));

describe("a disconnect request", () => {
  it("is refused when it leaves the site or names no identifier", () => {
    const parse = (changes: object) => parseDisconnectRequest(new URLSearchParams(written(changes)).get("request") ?? "");
    expect(parse({})).toEqual(disconnectRequest);
    for (const changes of [{ returnURL: "https://evil.example/" }, { installationID: "x" }, { keyID: "" }, { state: "short" }, { siteOrigin: "http://shop.example" }]) {
      expect(parse(changes), JSON.stringify(changes)).toBeUndefined();
    }
  });
});

describe("the Disconnect screen", () => {
  it("says what stops and what stays, turns everything off after one confirmation, and goes back", async () => {
    const { stored, api, leave } = show();
    expect(await screen.findByText(/your prices, your stock, your orders/)).toBeTruthy();
    expect(api.setPublicAccess).not.toHaveBeenCalled();
    await confirm();
    await waitFor(() => expect(leave).toHaveBeenCalledWith(disconnectedAddress(disconnectRequest)));
    expect(stored.assistants[0]?.document.publicAccess).toBe(false);
    expect(stored.installations[0]?.active).toBe(false);
    expect(stored.keys).toEqual([]);
    expect(Object.fromEntries(new URL(String(leave.mock.calls[0]?.[0])).searchParams)).toEqual({ page: "wisp-embed", disconnected: "1", state: disconnectRequest.state });
    expect(readSiteRequest()).toBeUndefined();
  });

  it("goes on after a failure without leaving before the end", async () => {
    const { api, stored, leave } = show();
    api.revokeBackOfficeKey.mockResolvedValueOnce({ kind: "unknown" });
    await confirm();
    expect((await screen.findByRole("alert")).textContent).toMatch(/Try again/);
    expect(screen.getByText("Stopped")).toBeTruthy();
    expect(leave).not.toHaveBeenCalled();
    await confirm("Try again");
    await waitFor(() => expect(leave).toHaveBeenCalledTimes(1));
    expect(stored.keys).toEqual([]);
  });

  it("changes nothing for a link that names the connection of another site", async () => {
    const elsewhere = [
      { ...connectedBefore(), installations: [installationOf({ siteOrigin: "https://other.example" })] },
      { ...connectedBefore(), assistants: [assistantOf(staffID, { allowedOrigins: ["https://other.example"] })] },
    ];
    for (const initial of elsewhere) {
      const { api } = show(initial);
      expect((await screen.findByRole("alert")).textContent).toMatch(/another site/);
      expect(screen.queryByRole("button", { name: /Disconnect/ })).toBeNull();
      expect(api.setPublicAccess).not.toHaveBeenCalled();
      expect(api.revokeBackOfficeKey).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("keeps the Assistant on the other sites that show it", async () => {
    const { stored, leave } = show({ ...connectedBefore(), installations: [installationOf(), installationOf({ installationID: "other", siteOrigin: "https://other.example" })] });
    expect(await screen.findByText(/goes on at other.example/)).toBeTruthy();
    await confirm();
    await waitFor(() => expect(leave).toHaveBeenCalled());
    expect(stored.assistants[0]?.document.publicAccess).toBe(true);
    expect(stored.installations.map((entry) => entry.active)).toEqual([false, true]);
  });

  it("says that this Organization does not know the shop instead of pretending", async () => {
    const { leave } = show({});
    expect(await screen.findByText(/has no connection with shop.example/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "It is already gone, go back" }));
    expect(leave).toHaveBeenCalledWith(disconnectedAddress(disconnectRequest));
  });

  it("goes back to the shop, which says that nothing changed, when cancelled", async () => {
    const { leave } = show();
    await screen.findByText("What stays");
    fireEvent.click(screen.getByRole("button", { name: "Cancel and go back" }));
    expect(leave).toHaveBeenCalledWith(`${disconnectRequest.returnURL}&wispNotice=cancelled`);
  });
});
