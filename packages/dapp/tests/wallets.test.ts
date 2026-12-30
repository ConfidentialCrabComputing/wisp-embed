import { describe, expect, it, vi } from "vitest";
import { browserProvider, demoWallets, firstAddress, parseChainID, readBrowserWallet, scopeOf, watchBrowserWallet } from "../src/wallets.js";
import type { WalletProvider } from "../src/wallets.js";

const address = "0xAbCdEf0000000000000000000000000000000042";

function providerAnswering(answers: Record<string, unknown>): WalletProvider & { methods: string[] } {
  const methods: string[] = [];
  return {
    methods,
    request: async ({ method }) => {
      methods.push(method);
      return answers[method];
    },
  };
}

describe("the wallet values", () => {
  it("read a chain ID from a positive hex quantity or a positive integer", () => {
    expect(parseChainID("0x1")).toBe(1);
    expect(parseChainID("0x2105")).toBe(8453);
    expect(parseChainID(8453)).toBe(8453);
    for (const bad of ["1", "0x", "0x0", "0xzz", 0, -1, 1.5, undefined, "0x20000000000000"]) {
      expect(parseChainID(bad)).toBeUndefined();
    }
  });

  it("read the first well-formed address", () => {
    expect(firstAddress([address, "other"])).toBe(address);
    for (const bad of [[], ["0x12"], [42], "0x12", undefined]) {
      expect(firstAddress(bad)).toBeUndefined();
    }
  });

  it("give each wallet and chain its own lowercase scope", () => {
    expect(scopeOf({ label: "A", address, chainID: 8453, kind: "browser" })).toBe("eip155:8453:0xabcdef0000000000000000000000000000000042");
    expect(new Set(demoWallets.map(scopeOf)).size).toBe(demoWallets.length);
  });

  it("find the injected provider", () => {
    expect(browserProvider()).toBeUndefined();
    const provider = providerAnswering({});
    (window as { ethereum?: WalletProvider }).ethereum = provider;
    expect(browserProvider()).toBe(provider);
    delete (window as { ethereum?: WalletProvider }).ethereum;
  });
});

describe("readBrowserWallet", () => {
  it("reads the account and chain with read methods only", async () => {
    const provider = providerAnswering({ eth_requestAccounts: [address], eth_chainId: "0x1" });
    expect(await readBrowserWallet(provider, "eth_requestAccounts")).toEqual({ label: "Browser wallet", address, chainID: 1, kind: "browser" });
    expect(provider.methods).toEqual(["eth_requestAccounts", "eth_chainId"]);
  });

  it("answers nothing without an account and refuses a chain it cannot read", async () => {
    expect(await readBrowserWallet(providerAnswering({ eth_accounts: [] }), "eth_accounts")).toBeUndefined();
    await expect(readBrowserWallet(providerAnswering({ eth_accounts: [address], eth_chainId: "1" }), "eth_accounts")).rejects.toThrow("chain");
  });
});

describe("watchBrowserWallet", () => {
  it("passes the parsed account and chain and removes its listeners", () => {
    const listeners = new Map<string, (value: unknown) => void>();
    const provider: WalletProvider = {
      request: async () => undefined,
      on: (event, listener) => listeners.set(event, listener),
      removeListener: (event) => listeners.delete(event),
    };
    const onAccounts = vi.fn();
    const onChain = vi.fn();
    const stop = watchBrowserWallet(provider, onAccounts, onChain);
    listeners.get("accountsChanged")?.([address]);
    listeners.get("accountsChanged")?.([]);
    listeners.get("chainChanged")?.("0xa");
    expect(onAccounts.mock.calls).toEqual([[address], [undefined]]);
    expect(onChain).toHaveBeenCalledWith(10);
    stop();
    expect(listeners.size).toBe(0);
  });

  it("accepts a provider without events", () => {
    expect(() => watchBrowserWallet({ request: async () => undefined }, vi.fn(), vi.fn())()).not.toThrow();
  });
});
