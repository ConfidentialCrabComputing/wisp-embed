import type { PortfolioSource } from "./config.js";
import { parseChainID } from "./wallets.js";
import type { Wallet, WalletProvider } from "./wallets.js";

export interface Holding {
  symbol: string;
  amount: string;
  usdValue?: number;
}

export interface Portfolio {
  address: string;
  chain: string;
  source: PortfolioSource;
  holdings: Holding[];
}

export const portfolioTool = {
  name: "getPortfolio",
  description: "Reads the public holdings of the wallet the visitor has connected on the page. Takes no arguments: it always answers for the connected wallet.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
} as const;

export const portfolioFixtures: Readonly<Record<string, readonly Holding[]>> = {
  "0xada0000000000000000000000000000000000001": [
    { symbol: "ETH", amount: "1.25", usdValue: 4375 },
    { symbol: "USDC", amount: "820", usdValue: 820 },
  ],
  "0xba00000000000000000000000000000000000002": [
    { symbol: "ETH", amount: "0.4", usdValue: 1400 },
    { symbol: "DAI", amount: "150", usdValue: 150 },
  ],
  "0xc1e0000000000000000000000000000000000003": [],
};

const nativeSymbols: Readonly<Record<number, string>> = { 1: "ETH", 10: "ETH", 137: "POL", 8453: "ETH", 42161: "ETH" };
const quantityPattern = /^0x[0-9a-fA-F]{1,64}$/;
const nativeDecimals = 18;

export function parseQuantity(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !quantityPattern.test(value)) {
    return undefined;
  }
  return BigInt(value);
}

export function formatUnits(value: bigint, decimals = nativeDecimals): string {
  const base = 10n ** BigInt(decimals);
  const whole = value / base;
  const fraction = (value % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  if (fraction === "") {
    return whole.toString();
  }
  return `${whole}.${fraction}`;
}

async function sameChain(provider: WalletProvider, wallet: Wallet): Promise<void> {
  if (parseChainID(await provider.request({ method: "eth_chainId" })) !== wallet.chainID) {
    throw new Error("The wallet moved to another chain; ask again");
  }
}

async function nativeHolding(provider: WalletProvider | undefined, wallet: Wallet): Promise<Holding> {
  if (!provider) {
    throw new Error("No browser wallet can read this balance");
  }
  const symbol = nativeSymbols[wallet.chainID];
  if (!symbol) {
    throw new Error(`This page does not know the native token of chain ${wallet.chainID}`);
  }
  await sameChain(provider, wallet);
  const balance = parseQuantity(await provider.request({ method: "eth_getBalance", params: [wallet.address, "latest"] }));
  await sameChain(provider, wallet);
  if (balance === undefined) {
    throw new Error("The wallet answered a balance this page cannot read");
  }
  return { symbol, amount: formatUnits(balance) };
}

/*
 * The result of getPortfolio, and the only data it sends to the model: the
 * connected address, its chain, where the numbers come from and the
 * holdings. With "fixtures" they are the fixed demo holdings; with "wallet"
 * only the native balance, read by eth_getBalance on the connected chain.
 */
export async function readPortfolio(source: PortfolioSource, wallet: Wallet, provider: WalletProvider | undefined): Promise<Portfolio> {
  const address = wallet.address.toLowerCase();
  const chain = `eip155:${wallet.chainID}`;
  if (source === "fixtures") {
    return { address, chain, source, holdings: [...(portfolioFixtures[address] ?? [])] };
  }
  return { address, chain, source, holdings: [await nativeHolding(provider, wallet)] };
}
