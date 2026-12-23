export interface WalletProvider {
  request: (call: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, listener: (value: unknown) => void) => void;
  removeListener?: (event: string, listener: (value: unknown) => void) => void;
}

export interface Wallet {
  label: string;
  address: string;
  chainID: number;
  kind: "demo" | "browser";
}

export const demoWallets: readonly Wallet[] = [
  { label: "Ada", address: "0xada0000000000000000000000000000000000001", chainID: 1, kind: "demo" },
  { label: "Bao", address: "0xba00000000000000000000000000000000000002", chainID: 1, kind: "demo" },
  { label: "Cleo", address: "0xc1e0000000000000000000000000000000000003", chainID: 1, kind: "demo" },
];

const addressPattern = /^0x[0-9a-fA-F]{40}$/;
const chainIDPattern = /^0x[0-9a-fA-F]{1,16}$/;

function chainNumberOf(value: unknown): number | undefined {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value !== "string" || !chainIDPattern.test(value)) {
    return undefined;
  }
  return Number.parseInt(value, 16);
}

export function parseChainID(value: unknown): number | undefined {
  const chainID = chainNumberOf(value);
  if (chainID === undefined) {
    return undefined;
  }
  if (chainID <= 0 || !Number.isSafeInteger(chainID)) {
    return undefined;
  }
  return chainID;
}

export function firstAddress(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const [address] = value;
  if (typeof address !== "string" || !addressPattern.test(address)) {
    return undefined;
  }
  return address;
}

/*
 * The Browser Key scope of a wallet: its chain and lowercase address, the
 * same value each time. It is a local label, not authentication: anyone
 * with this browser profile can select any address and read its history.
 */
export function scopeOf(wallet: Wallet): string {
  return `eip155:${wallet.chainID}:${wallet.address.toLowerCase()}`;
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function browserProvider(): WalletProvider | undefined {
  return (window as { ethereum?: WalletProvider }).ethereum;
}

/*
 * Reads the account and chain of an injected wallet with read methods only:
 * eth_requestAccounts when the End User clicks, eth_accounts on a reload,
 * which never prompts. It asks for no signature and no transaction.
 */
export async function readBrowserWallet(provider: WalletProvider, method: "eth_requestAccounts" | "eth_accounts"): Promise<Wallet | undefined> {
  const address = firstAddress(await provider.request({ method }));
  if (!address) {
    return undefined;
  }
  const chainID = parseChainID(await provider.request({ method: "eth_chainId" }));
  if (chainID === undefined) {
    throw new Error("The wallet named a chain this page cannot read");
  }
  return { label: "Browser wallet", address, chainID, kind: "browser" };
}

export function watchBrowserWallet(provider: WalletProvider, onAccounts: (address: string | undefined) => void, onChain: (chainID: number | undefined) => void): () => void {
  const accounts = (value: unknown) => onAccounts(firstAddress(value));
  const chain = (value: unknown) => onChain(parseChainID(value));
  provider.on?.("accountsChanged", accounts);
  provider.on?.("chainChanged", chain);
  return () => {
    provider.removeListener?.("accountsChanged", accounts);
    provider.removeListener?.("chainChanged", chain);
  };
}
