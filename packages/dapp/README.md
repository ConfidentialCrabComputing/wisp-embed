# Static dapp example

A portfolio assistant for a Web3 site that has no backend. The page is static files. It talks to a public Assistant with the browser SDK, and its Client Tool `getPortfolio` reads public wallet data in the page.

The build holds no API key, no Session Token route and no Organization route. `pnpm --filter @wisp-embed/dapp build` fails if the build holds an API key, or a service route that opens a string or follows a template value (`${base}/v1/...`) and is not one of the browser routes of the SDK (`scripts/buildCheck.ts`), and the browser check runs the same check in the CI job `browser-tests`. Opening a Conversation asks the wallet for no signature and no transaction.

## Run it

1. Make a public Assistant (see [The Assistant](#the-assistant)).
2. Write `config.json` next to `index.html`:

   ```json
   { "serviceURL": "https://embed.example.com", "assistantID": "<public Assistant ID>", "portfolio": "wallet" }
   ```

   `serviceURL` is an origin, with no path. `portfolio` is `"wallet"` (the native balance of a browser wallet) or `"fixtures"` (three demo wallets with fixed holdings). The file holds public values only. The build does not contain it: the host writes it.

3. Run `pnpm --filter @wisp-embed/dapp dev` with `config.json` in `packages/dapp/`, or run `pnpm --filter @wisp-embed/dapp build` and put `dist/` and `config.json` on any static host.

`"verification": "off"` is accepted only when the page and the service both run on the loopback interface, as in the local check.

## The Assistant

An Organization makes the Assistant in the Console or with its API. The static page cannot do it. The Assistant needs:

- `access: "noBackend"` and `publicAccess: true`;
- the site's origin in `allowedOrigins`;
- no Prompt Variables;
- the shared caps of a public Assistant, which every visitor shares;
- the Client Tool below.

```json
{
  "name": "getPortfolio",
  "description": "Reads the public holdings of the wallet the visitor has connected on the page. Takes no arguments: it always answers for the connected wallet.",
  "parameters": { "type": "object", "properties": {}, "additionalProperties": false }
}
```

## What the tool sends to the model

`getPortfolio` takes no arguments, so the model cannot ask about another address. It answers for the wallet connected when it runs. Its result is the only data it sends:

| Field      | Value                                                                       |
| ---------- | --------------------------------------------------------------------------- |
| `address`  | the connected address, in lowercase                                         |
| `chain`    | `eip155:<chainID>`                                                          |
| `source`   | `"fixtures"` or `"wallet"`                                                  |
| `holdings` | `{ symbol, amount, usdValue? }` items; `amount` is a decimal string         |

With `"wallet"`, the page reads only the native balance, with `eth_getBalance`, on Ethereum, Optimism, Polygon, Base and Arbitrum One. On another chain the tool answers an error. It does not find tokens or NFTs. The page shows the exact result under each tool call ("sent to the Assistant"). The result is in the Conversation history, so it shows again when the Conversation opens again.

## Wallets

- The page calls only read methods of the wallet: `eth_requestAccounts` when the visitor clicks "Browser wallet", `eth_accounts` after a reload (no prompt), `eth_chainId` and `eth_getBalance`. The tool reads the chain again before and after the balance, and refuses if the wallet moved to another chain. It never calls `personal_sign`, `eth_sign*`, `eth_signTypedData*` or `eth_sendTransaction`.
- To get a Session Token, the SDK signs a proof with its Browser Key, a WebCrypto key that the browser keeps. That signature is silent and does not use the wallet.
- Each wallet and chain has its own Browser Key scope, `eip155:<chainID>:<lowercase address>`. A change of account or chain shows the history of the new wallet. An empty account list disconnects the wallet.
- The scope is a local label, not authentication. Anyone who uses this browser profile can select any address and read its history.
- "Disconnect" closes the Conversation and forgets the choice in this page. It does not remove the site's permission in the wallet extension.

## History

The sidebar lists the Conversations of the connected wallet, the most recent first, 20 at a time with "Load more". After a reload, the End User opens a Conversation again from the sidebar. "Delete" removes it from the service.

## Budget refusals

A public Assistant has caps that all visitors share. When a cap is used, the page says which budget it is and when the visitor can ask again. "Send" stays disabled until that time.

## When storage is unavailable

- IndexedDB keeps each wallet's Browser Key. When the browser blocks it, the page makes a key for this visit and says so. The Conversations of the visit stay readable until the page reloads. After a reload, the page starts a new history. A key that the browser kept before is not overwritten: its history comes back when storage works again.
- `sessionStorage` keeps the wallet choice over a reload. When the browser blocks it, the page opens with no wallet after a reload.

## Checks

```sh
pnpm --filter @wisp-embed/dapp test
pnpm --filter @wisp-embed/dapp test:browser
```

The browser check builds the page, serves it from a static host and runs it in Chromium against the real service with a fake model. It checks that each tool result goes to the Conversation of its wallet, that the wallet gets only read calls and that the page contacts only the static host and the service. It needs PostgreSQL and the model of the service's Set up.
