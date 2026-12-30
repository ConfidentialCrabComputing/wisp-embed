import { describe, expect, it } from "vitest";
import { formatUnits, parseQuantity, portfolioFixtures, portfolioTool, readPortfolio } from "../src/portfolio.js";
import { demoWallets } from "../src/wallets.js";
import type { Wallet, WalletProvider } from "../src/wallets.js";

const [ada, bao, cleo] = demoWallets as [Wallet, Wallet, Wallet];

function balanceProvider(balance: unknown, calls: unknown[][] = [], chainID = "0x89"): WalletProvider {
  return {
    request: async ({ method, params }) => {
      calls.push([method, ...(params ?? [])]);
      if (method === "eth_chainId") {
        return chainID;
      }
      return balance;
    },
  };
}

describe("the portfolio tool", () => {
  it("takes no arguments", () => {
    expect(portfolioTool.parameters).toEqual({ type: "object", properties: {}, additionalProperties: false });
  });

  it("answers the fixed holdings of each demo wallet", async () => {
    expect(await readPortfolio("fixtures", ada, undefined)).toEqual({ address: ada.address, chain: "eip155:1", source: "fixtures", holdings: portfolioFixtures[ada.address] });
    expect((await readPortfolio("fixtures", bao, undefined)).holdings.map((holding) => holding.symbol)).toEqual(["ETH", "DAI"]);
    expect((await readPortfolio("fixtures", cleo, undefined)).holdings).toEqual([]);
    expect((await readPortfolio("fixtures", { ...ada, address: "0x" + "f".repeat(40) }, undefined)).holdings).toEqual([]);
  });

  it("reads the native balance of a browser wallet with eth_getBalance", async () => {
    const calls: unknown[][] = [];
    const wallet: Wallet = { label: "Browser wallet", address: "0xABC0000000000000000000000000000000000001", chainID: 137, kind: "browser" };
    expect(await readPortfolio("wallet", wallet, balanceProvider("0x1bc16d674ec80000", calls))).toEqual({
      address: "0xabc0000000000000000000000000000000000001",
      chain: "eip155:137",
      source: "wallet",
      holdings: [{ symbol: "POL", amount: "2" }],
    });
    expect(calls).toEqual([["eth_chainId"], ["eth_getBalance", wallet.address, "latest"], ["eth_chainId"]]);
    await expect(readPortfolio("wallet", { ...wallet, chainID: 99 }, balanceProvider("0x0", [], "0x63"))).rejects.toThrow("native token of chain 99");
  });

  it("refuses when the wallet moves to another chain while the balance is read", async () => {
    const chains = ["0x1", "0x89"];
    const provider: WalletProvider = {
      request: async ({ method }) => {
        if (method === "eth_chainId") {
          return chains.shift();
        }
        return "0x1";
      },
    };
    await expect(readPortfolio("wallet", ada, provider)).rejects.toThrow("another chain");
  });

  it("refuses when the wallet moved to another chain since it connected", async () => {
    const calls: unknown[][] = [];
    await expect(readPortfolio("wallet", ada, balanceProvider("0x1", calls, "0x89"))).rejects.toThrow("another chain");
    expect(calls).toEqual([["eth_chainId"]]);
  });

  it("refuses without a provider or with a balance it cannot read", async () => {
    await expect(readPortfolio("wallet", ada, undefined)).rejects.toThrow("No browser wallet");
    await expect(readPortfolio("wallet", ada, balanceProvider(12, [], "0x1"))).rejects.toThrow("cannot read");
  });
});

describe("the amounts", () => {
  it("parse hex quantities without losing precision", () => {
    expect(parseQuantity("0xde0b6b3a7640000")).toBe(10n ** 18n);
    for (const bad of ["12", "0x", "0xg", 12, undefined]) {
      expect(parseQuantity(bad)).toBeUndefined();
    }
  });

  it("format units with no trailing zeros", () => {
    expect(formatUnits(0n)).toBe("0");
    expect(formatUnits(1_500_000_000_000_000_000n)).toBe("1.5");
    expect(formatUnits(123_456_789_012_345_678_901_234_567n)).toBe("123456789.012345678901234567");
    expect(formatUnits(1n)).toBe("0.000000000000000001");
    expect(formatUnits(1234n, 2)).toBe("12.34");
  });
});
