import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import type { DappConfig } from "../src/config.js";
import type { WalletProvider } from "../src/wallets.js";
import { fake, freshConversation } from "./fakeReact.js";
import type { ProviderProps } from "./fakeReact.js";

vi.mock("@usewisp/embed-react/conversationProvider", () => ({
  ConversationProvider: (props: ProviderProps) => {
    fake.providers.push(props);
    return <div data-scope={props.browserKeyScope}>{props.children}</div>;
  },
}));
vi.mock("@usewisp/embed-react/useConversation", () => ({ useConversation: () => fake.conversation }));
vi.mock("@usewisp/embed-react/useConversationClientTool", () => ({
  useConversationClientTool: (name: string, handler: () => unknown) => fake.tools.set(name, handler),
}));

const config: DappConfig = { serviceURL: "https://embed.example", assistantID: "6f1c2b9e-3a4d-4e5f-8a7b-9c0d1e2f3a4b", portfolio: "fixtures" };
const browserAddress = "0xBEEF000000000000000000000000000000000007";

function walletProvider(answers: Record<string, unknown>) {
  const listeners = new Map<string, (value: unknown) => void>();
  const methods: string[] = [];
  const provider: WalletProvider = {
    request: async ({ method }) => {
      methods.push(method);
      const answer = answers[method];
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
    on: (event, listener) => listeners.set(event, listener),
    removeListener: (event) => listeners.delete(event),
  };
  return { provider, listeners, methods };
}

function scope(): string | null | undefined {
  return document.querySelector("[data-scope]")?.getAttribute("data-scope");
}

beforeEach(() => {
  fake.providers.length = 0;
  fake.tools.clear();
  sessionStorage.clear();
  freshConversation();
});

afterEach(cleanup);

describe("App with the demo wallets", () => {
  it("opens no Conversation before a wallet is connected", () => {
    render(<App config={config} provider={undefined} />);
    expect(screen.getByText(/Connect a wallet/)).toBeTruthy();
    expect(fake.providers).toHaveLength(0);
    expect(screen.queryByText("Browser wallet")).toBeNull();
  });

  it("gives each wallet its own scope, keeps the choice over a reload and disconnects", async () => {
    const view = render(<App config={config} provider={undefined} />);
    fireEvent.click(screen.getByRole("button", { name: /^Ada/ }));
    expect(scope()).toBe("eip155:1:0xada0000000000000000000000000000000000001");
    expect(fake.providers.at(-1)).toMatchObject({ serviceURL: config.serviceURL, assistantID: config.assistantID });
    fireEvent.click(screen.getByRole("button", { name: /^Bao/ }));
    expect(scope()).toBe("eip155:1:0xba00000000000000000000000000000000000002");
    view.unmount();
    render(<App config={config} provider={undefined} />);
    expect(scope()).toBe("eip155:1:0xba00000000000000000000000000000000000002");
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(scope()).toBeUndefined();
    expect(sessionStorage.length).toBe(0);
    await waitFor(() => expect(screen.getByText(/Connect a wallet/)).toBeTruthy());
  });

  it("ignores a browser wallet chosen in the wallet mode of the same site", async () => {
    sessionStorage.setItem("wisp-dapp-wallet", "browser");
    const { provider, methods } = walletProvider({ eth_accounts: [browserAddress], eth_chainId: "0x1" });
    render(<App config={config} provider={provider} />);
    await act(async () => undefined);
    expect(methods).toEqual([]);
    expect(screen.queryByText(/No browser wallet/)).toBeNull();
    expect(scope()).toBeUndefined();
  });

  it("does not restore a demo wallet in wallet mode", () => {
    sessionStorage.setItem("wisp-dapp-wallet", "demo:0xada0000000000000000000000000000000000001");
    render(<App config={{ ...config, portfolio: "wallet" }} provider={undefined} />);
    expect(scope()).toBeUndefined();
  });

  it("says what a lost Browser Key means and clears the notice on the next wallet", () => {
    render(<App config={config} provider={undefined} />);
    fireEvent.click(screen.getByRole("button", { name: /^Ada/ }));
    act(() => fake.providers.at(-1)?.onBrowserKeyStorageUnavailable?.());
    expect(screen.getByRole("status").textContent).toContain("after a reload the page starts a new history");
    fireEvent.click(screen.getByRole("button", { name: /^Cleo/ }));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("App with a browser wallet", () => {
  const walletConfig: DappConfig = { ...config, portfolio: "wallet" };

  it("says when no wallet is installed, but not on a reload", async () => {
    sessionStorage.setItem("wisp-dapp-wallet", "browser");
    render(<App config={walletConfig} provider={undefined} />);
    await act(async () => undefined);
    expect(screen.queryByText(/No browser wallet is installed/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Browser wallet" }));
    expect(screen.getByText(/No browser wallet is installed/)).toBeTruthy();
  });

  it("connects with read methods, follows account and chain changes, ignores an unreadable chain and drops the wallet on an empty account list", async () => {
    const { provider, listeners, methods } = walletProvider({ eth_requestAccounts: [browserAddress], eth_chainId: "0x2105" });
    const view = render(<App config={walletConfig} provider={provider} />);
    fireEvent.click(screen.getByRole("button", { name: "Browser wallet" }));
    await waitFor(() => expect(scope()).toBe("eip155:8453:0xbeef000000000000000000000000000000000007"));
    expect(methods).toEqual(["eth_requestAccounts", "eth_chainId"]);
    act(() => listeners.get("chainChanged")?.("0x1"));
    expect(scope()).toBe("eip155:1:0xbeef000000000000000000000000000000000007");
    act(() => listeners.get("accountsChanged")?.(["0x00000000000000000000000000000000000000AA"]));
    expect(scope()).toBe("eip155:1:0x00000000000000000000000000000000000000aa");
    act(() => listeners.get("chainChanged")?.("bad"));
    expect(scope()).toBe("eip155:1:0x00000000000000000000000000000000000000aa");
    act(() => listeners.get("accountsChanged")?.([]));
    expect(scope()).toBeUndefined();
    view.unmount();
    expect(listeners.size).toBe(0);
  });

  it("keeps a connection that the visitor approves after the wallet sent an empty account list", async () => {
    let answerClick: (value: unknown) => void = () => undefined;
    const listeners = new Map<string, (value: unknown) => void>();
    const provider: WalletProvider = {
      request: async ({ method }) => {
        if (method === "eth_requestAccounts") {
          return new Promise((resolve) => (answerClick = resolve));
        }
        return "0x1";
      },
      on: (event, listener) => listeners.set(event, listener),
      removeListener: (event) => listeners.delete(event),
    };
    render(<App config={walletConfig} provider={provider} />);
    fireEvent.click(screen.getByRole("button", { name: "Browser wallet" }));
    await waitFor(() => expect(listeners.size).toBe(2));
    act(() => listeners.get("accountsChanged")?.([]));
    await act(async () => answerClick([browserAddress]));
    expect(scope()).toBe("eip155:1:0xbeef000000000000000000000000000000000007");
  });

  it("does not reconnect after a reload a wallet that reported no account meanwhile", async () => {
    sessionStorage.setItem("wisp-dapp-wallet", "browser");
    let answerSilent: (value: unknown) => void = () => undefined;
    const listeners = new Map<string, (value: unknown) => void>();
    const provider: WalletProvider = {
      request: async ({ method }) => {
        if (method === "eth_accounts") {
          return new Promise((resolve) => (answerSilent = resolve));
        }
        return "0x1";
      },
      on: (event, listener) => listeners.set(event, listener),
      removeListener: (event) => listeners.delete(event),
    };
    render(<App config={walletConfig} provider={provider} />);
    await waitFor(() => expect(listeners.size).toBe(2));
    act(() => listeners.get("accountsChanged")?.([]));
    await act(async () => answerSilent([browserAddress]));
    expect(scope()).toBeUndefined();
    expect(sessionStorage.getItem("wisp-dapp-wallet")).toBeNull();
  });

  it("applies a chain change that the wallet sends while the page still reads it", async () => {
    let answerChain: (value: unknown) => void = () => undefined;
    const listeners = new Map<string, (value: unknown) => void>();
    const provider: WalletProvider = {
      request: async ({ method }) => {
        if (method === "eth_chainId") {
          return new Promise((resolve) => (answerChain = resolve));
        }
        return [browserAddress];
      },
      on: (event, listener) => listeners.set(event, listener),
      removeListener: (event) => listeners.delete(event),
    };
    render(<App config={walletConfig} provider={provider} />);
    fireEvent.click(screen.getByRole("button", { name: "Browser wallet" }));
    await waitFor(() => expect(listeners.size).toBe(2));
    act(() => listeners.get("chainChanged")?.("0xa"));
    await act(async () => answerChain("0x1"));
    expect(scope()).toBe("eip155:10:0xbeef000000000000000000000000000000000007");
  });

  it("reconnects after a reload without a prompt and says when the wallet refuses", async () => {
    sessionStorage.setItem("wisp-dapp-wallet", "browser");
    const silent = walletProvider({ eth_accounts: [browserAddress], eth_chainId: "0x1" });
    const view = render(<App config={walletConfig} provider={silent.provider} />);
    await waitFor(() => expect(scope()).toBe("eip155:1:0xbeef000000000000000000000000000000000007"));
    expect(silent.methods).toEqual(["eth_accounts", "eth_chainId"]);
    view.unmount();
    const refusing = walletProvider({ eth_requestAccounts: new Error("User rejected the request.") });
    render(<App config={walletConfig} provider={refusing.provider} />);
    fireEvent.click(screen.getByRole("button", { name: "Browser wallet" }));
    expect(await screen.findByText("The wallet did not connect: User rejected the request.")).toBeTruthy();
  });

  it("applies an account change and a chain change sent together", async () => {
    const { provider, listeners } = walletProvider({ eth_requestAccounts: [browserAddress], eth_chainId: "0x1" });
    render(<App config={walletConfig} provider={provider} />);
    fireEvent.click(screen.getByRole("button", { name: "Browser wallet" }));
    await waitFor(() => expect(scope()).toBe("eip155:1:0xbeef000000000000000000000000000000000007"));
    act(() => {
      listeners.get("accountsChanged")?.(["0x00000000000000000000000000000000000000AA"]);
      listeners.get("chainChanged")?.("0xa");
    });
    expect(scope()).toBe("eip155:10:0x00000000000000000000000000000000000000aa");
  });

  it("keeps the storage notice while the wallet stays the same and ignores a late silent reconnection", async () => {
    sessionStorage.setItem("wisp-dapp-wallet", "browser");
    let answerSilent: (value: unknown) => void = () => undefined;
    const { provider, listeners } = walletProvider({ eth_requestAccounts: [browserAddress], eth_chainId: "0x1" });
    const request = provider.request;
    provider.request = (call) => {
      if (call.method === "eth_accounts") {
        return new Promise((resolve) => (answerSilent = resolve));
      }
      return request(call);
    };
    render(<App config={walletConfig} provider={provider} />);
    fireEvent.click(screen.getByRole("button", { name: "Browser wallet" }));
    await waitFor(() => expect(scope()).toBe("eip155:1:0xbeef000000000000000000000000000000000007"));
    act(() => fake.providers.at(-1)?.onBrowserKeyStorageUnavailable?.());
    act(() => listeners.get("accountsChanged")?.([browserAddress.toLowerCase()]));
    expect(screen.getByRole("status")).toBeTruthy();
    await act(async () => answerSilent(["0x00000000000000000000000000000000000000AA"]));
    expect(scope()).toBe("eip155:1:0xbeef000000000000000000000000000000000007");
  });

  it("keeps a click made while a silent reconnection still runs and hides that reconnection's failure", async () => {
    sessionStorage.setItem("wisp-dapp-wallet", "browser");
    let failSilent: (error: Error) => void = () => undefined;
    let answerClick: (value: unknown) => void = () => undefined;
    const provider: WalletProvider = {
      request: async ({ method }) => {
        if (method === "eth_accounts") {
          return new Promise((_, reject) => (failSilent = reject));
        }
        if (method === "eth_requestAccounts") {
          return new Promise((resolve) => (answerClick = resolve));
        }
        return "0x1";
      },
    };
    render(<App config={walletConfig} provider={provider} />);
    fireEvent.click(screen.getByRole("button", { name: "Browser wallet" }));
    await act(async () => failSilent(new Error("locked")));
    expect(scope()).toBeUndefined();
    await act(async () => answerClick([browserAddress]));
    expect(screen.queryByText(/did not connect/)).toBeNull();
    expect(scope()).toBe("eip155:1:0xbeef000000000000000000000000000000000007");
  });

  it("stays disconnected when the wallet shares no account", async () => {
    const { provider } = walletProvider({ eth_requestAccounts: [] });
    render(<App config={walletConfig} provider={provider} />);
    fireEvent.click(screen.getByRole("button", { name: "Browser wallet" }));
    await act(async () => undefined);
    expect(scope()).toBeUndefined();
  });
});
