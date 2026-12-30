import { useEffect, useRef, useState } from "react";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import type { DappConfig } from "./config.js";
import { errorMessage } from "./errorMessage.js";
import { readSavedWallet, saveWallet } from "./savedWallet.js";
import { WalletConversation } from "./WalletConversation.js";
import { demoWallets, readBrowserWallet, scopeOf, shortAddress, watchBrowserWallet } from "./wallets.js";
import type { Wallet, WalletProvider } from "./wallets.js";

interface AppProps {
  config: DappConfig;
  provider: WalletProvider | undefined;
}

function savedChoiceOf(wallet: Wallet | undefined): string | undefined {
  if (!wallet) {
    return undefined;
  }
  if (wallet.kind === "browser") {
    return "browser";
  }
  return `demo:${wallet.address}`;
}

export function App({ config, provider }: AppProps) {
  const [wallet, setWallet] = useState<Wallet | undefined>(() => {
    if (config.portfolio !== "fixtures") {
      return undefined;
    }
    const saved = readSavedWallet();
    return demoWallets.find((each) => saved === savedChoiceOf(each));
  });
  const [lostScope, setLostScope] = useState<string>();
  const [problem, setProblem] = useState("");
  const choices = useRef(0);
  const seen = useRef<Partial<Pick<Wallet, "address" | "chainID">>>({});
  const silentRead = useRef(false);

  const choose = (next: Wallet | undefined) => {
    choices.current += 1;
    saveWallet(savedChoiceOf(next));
    setWallet(next);
  };

  const drop = () => {
    if (silentRead.current) {
      choices.current += 1;
    }
    saveWallet(undefined);
    setWallet(undefined);
  };

  const update = (change: Pick<Wallet, "address"> | Pick<Wallet, "chainID">) => {
    seen.current = { ...seen.current, ...change };
    setWallet((current) => {
      if (!current) {
        return current;
      }
      return { ...current, ...change };
    });
  };

  const connectBrowser = (method: "eth_requestAccounts" | "eth_accounts") => {
    if (!provider) {
      setProblem("No browser wallet is installed in this browser.");
      return;
    }
    setProblem("");
    choices.current += 1;
    const started = choices.current;
    seen.current = {};
    silentRead.current = method === "eth_accounts";
    readBrowserWallet(provider, method)
      .then((next) => {
        if (next && started === choices.current) {
          choose({ ...next, ...seen.current });
        }
      })
      .catch((error: unknown) => {
        if (started === choices.current) {
          setProblem(`The wallet did not connect: ${errorMessage(error)}`);
        }
      });
  };

  useEffect(() => {
    if (config.portfolio === "wallet" && provider && readSavedWallet() === "browser") {
      connectBrowser("eth_accounts");
    }
  }, []);

  useEffect(() => {
    if (!provider || config.portfolio !== "wallet") {
      return;
    }
    return watchBrowserWallet(
      provider,
      (address) => {
        if (!address) {
          drop();
          return;
        }
        update({ address });
      },
      (chainID) => {
        if (chainID !== undefined) {
          update({ chainID });
        }
      },
    );
  }, [provider, config.portfolio]);

  return (
    <main>
      <header>
        <strong>Portfolio assistant</strong>
        <span className="note">static site · no backend · no wallet signature</span>
        <nav aria-label="wallets">
          {config.portfolio === "fixtures" &&
            demoWallets.map((each) => (
              <button key={each.address} type="button" aria-pressed={wallet?.address === each.address} onClick={() => choose(each)}>
                {each.label} {shortAddress(each.address)}
              </button>
            ))}
          {config.portfolio === "wallet" && (
            <button type="button" aria-pressed={wallet?.kind === "browser"} onClick={() => connectBrowser("eth_requestAccounts")}>
              Browser wallet
            </button>
          )}
          <button type="button" disabled={!wallet} onClick={() => choose(undefined)}>
            Disconnect
          </button>
        </nav>
      </header>
      {problem && <p className="notice">{problem}</p>}
      {wallet && lostScope === scopeOf(wallet) && (
        <p className="notice" role="status">
          This browser did not keep this wallet's key. Its Conversations stay readable during this visit only: after a reload the page starts a new history, and the history kept before comes back once storage works again.
        </p>
      )}
      {!wallet && <p className="empty">Connect a wallet to see its Conversations. The page reads public data only and asks for no signature.</p>}
      {wallet && (
        <ConversationProvider
          key={scopeOf(wallet)}
          serviceURL={config.serviceURL}
          assistantID={config.assistantID}
          browserKeyScope={scopeOf(wallet)}
          verification={config.verification}
          onBrowserKeyStorageUnavailable={() => setLostScope(scopeOf(wallet))}
        >
          <WalletConversation wallet={wallet} source={config.portfolio} provider={provider} />
        </ConversationProvider>
      )}
    </main>
  );
}
