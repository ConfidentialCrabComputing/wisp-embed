# Embeddable Assistants: how they work

This document explains the widget, the connectors, the WordPress extension, the self-service start and the House Style. It is for the people and the agents who change this code. The terms come from [CONTEXT.md](../CONTEXT.md). To run everything, read [local-setup.md](local-setup.md).

A business gets two Assistants from one connection:

| Assistant | Access mode | Where | What it may do |
| --- | --- | --- | --- |
| For visitors | `noBackend` | The site of the business | Answers from live facts, moves the page, fills the basket, and sends a request that the visitor confirms |
| For the team | `endUser` | The back office, such as WordPress | Reads the business system and prepares changes. A person approves each one |

The model never changes the business by itself. That rule shapes most of what follows.

## The parts

```
Site of the business                    Wisp
┌──────────────────────────┐            ┌─────────────────────────────┐
│ page                     │   script   │ panel host                  │
│  └ loader ───────────────┼────────────┤  /embed/v1/<installation>.js│
│     └ iframe: panel ═════╪════════════╡  one origin per installation│
│        ▲ MessagePort     │  encrypted │                             │
│ connector scripts        │  channel   │ service (enclave) ── model  │
└───────┬──────────────────┘            │  └ PostgreSQL, sealed rows  │
        │ REST, same origin             └──────────────▲──────────────┘
┌───────▼──────────────────┐                           │ encrypted channel
│ back office (WordPress)  │                           │
│  └ staff panel ══════════╪═══════════════════════════╡
└──────────────────────────┘            ┌──────────────┴──────────────┐
                                        │ Console: Members, passkeys  │
                                        └─────────────────────────────┘
```

| Path | Role |
| --- | --- |
| `packages/protocol/src/installation.ts` | Installation, appearance and what the panel host may read |
| `packages/protocol/src/panelOrigin.ts` | The origin of each installation |
| `packages/protocol/src/backOfficeKey.ts` | Back-Office Key and Staff Pass |
| `packages/protocol/src/selfService.ts`, `houseStyle.ts` | Self-service start, House Style |
| `packages/service/src/` | The routes: `installationRoutes.ts`, `backOfficeKeyRoutes.ts`, `selfServiceRoutes.ts`, `houseStyleRoutes.ts` |
| `packages/service/migrations/027` to `029` | The tables of all of the above |
| `packages/widget/src/loader/` | The script on the page of the site |
| `packages/widget/src/panel/` | The conversation, in the frame that Wisp hosts |
| `packages/widget/host/panelHost.ts` | Serves the script and the panel |
| `packages/connector/src/packs/` | Starter Packs |
| `packages/connector/src/staff/` | The staff panel and the proposal card, the same in every back office |
| `packages/connector/wordpress/wisp-embed/` | The WordPress extension |
| `packages/connector/node/`, `demo/` | The same contract on Node, for the example businesses |
| `packages/console/src/` | Sites, Install, Appearance, House style, connection and keys |

## The widget

### Loading

1. The site has one script: `<script defer src="<panelBase>/embed/v1/<installationID>.js">`.
2. The panel host asks the service for the installation. It writes the published settings of the closed widget into the loader, so the page makes one request before anyone opens it.
3. The loader draws the closed widget in a shadow root. It creates the frame when the widget opens.
4. The panel in the frame opens the encrypted channel to the service and holds the Conversation.

The panel host answers only for an installation that is active, on an Assistant with public access and a published appearance. Every other case gives a loader that shows nothing, with `unavailable: true`. An outage gives the same answer as a pause, so a caller cannot tell them apart.

### Isolation

- Each installation has its own origin, `https://<installationID>.<panel host>`, so two sites never share storage.
- On a local machine the origin is a port from 4401 to 4464, which the last four digits of the installation ID spell in hexadecimal. A machine can therefore hold 64 installations.
- `frame-ancestors` names the one site that may show the panel.
- The loader and the panel speak through a `MessagePort`. The loader gives it only to its own frame and only to the expected origin. Both sides check each message against `src/shared/messages.ts`.
- What the visitor types stays in the frame. The page of the site never sees it.

### Client Tools of the page

`src/shared/pageTools.ts` declares the tools that work on any site, with the rules that go into the prompt. `src/loader/pageActions.ts` runs them. A site adds its own with `Wisp.registerTool(name, { run, card, view })`.

- A tool without `card` runs at once. Keep that for what the visitor asked for and can take back.
- A tool with `card` waits for the visitor. The contact typed there goes to the site, never to the model.
- The page is not read on a cart, checkout, account or sign-in page (`src/loader/pageReader.ts`, `isPrivatePage`).

See [the README of the widget](../packages/widget/README.md) for the formats, the attributes and the page API.

## The connector

### Levels

A Starter Pack gives each tool a level. The level decides who acts.

| Level | For | Effect |
| --- | --- | --- |
| `read` | both | Reads |
| `act` | both | Changes only what the person sees or can take back, such as opening a screen |
| `request` | visitors | Shows a card, then stores one request |
| `draft`, `change` | the team | Stores a proposal. Nothing is written before a person approves it |

`publicAssistantOf` and `staffAssistantOf` in `src/pack.ts` turn a pack into two Assistants. The rules that every staff Assistant shares are in the same file.

### Life of a change

1. The model calls a tool such as `proposePriceChange`.
2. The staff panel posts it to `POST proposals`. The back office checks the rights of the person, prepares the card from its own data, and stores a proposal with a fingerprint of what it would change.
3. The tool result gives the model the title and the note. The lines under `about`, such as an e-mail address, are for the person only.
4. The person edits, then approves with `POST proposals/:id/apply`. The back office checks the rights and the fingerprint again, writes in one transaction, and adds a line to the log with what is needed to undo it.
5. An e-mail leaves only after the transaction.

The states of a proposal are `waiting`, `applied`, `refused`, `stale`, `failed` and `replaced`. A second approval of an applied card changes nothing. A newer card for the same subject replaces the one that waits.

### The contract

`src/contract.ts` holds the shapes and `src/connectorRoutes.ts` the names. Every back office answers these routes under its own base path.

| Route | Who | Answer |
| --- | --- | --- |
| `POST session` | team | A Staff Pass |
| `GET attention` | team | What needs attention, computed by the back office and not by the model |
| `POST tools/:name` | team | A read |
| `POST proposals`, `GET proposals/:id` | team | A card |
| `POST proposals/:id/apply`, `/again`, `/refuse` | team | The card in its new state |
| `GET log`, `POST log/:id/undo` | team | The changes, and taking one back |
| `POST public/tools/:name` | visitors | A public read |
| `POST public/cards/:name`, `POST public/requests` | visitors | A card, then the stored request |
| `GET public/alive` | visitors | `410` once the business is disconnected |

### Sign-in of the team

The back office holds a Back-Office Key on its server. It signs a Staff Pass that names one person for one Assistant, for 120 seconds. The browser trades the pass once for a Session Token at `POST /v1/assistants/:id/back-office-session-tokens`, on the encrypted channel. PHP never opens that channel, and no secret reaches the browser.

A Back-Office Key can sign Staff Passes for its Assistant and nothing else. An Organization has 20 at most.

## The engine: actions that nobody here wrote

Many platforms let their extensions declare what an assistant may do. WordPress has the Abilities API, since version 6.9. PrestaShop modules mark a method with the attribute `PsMcpTool`. The engine in `packages/connector/php/` makes tools and cards out of these declarations. It knows no platform: each one gives it a list of `Action`.

| Class | Role |
| --- | --- |
| `Action` | One declared action: name, input schema, whether it only reads, how to run it, and whether this person may |
| `ActionEngine` | Search, reads, cards, writing and taking back |
| `ActionCard` | The fields of a card, from the JSON schema of the input |
| `Contacts` | Hides names, contacts and private notes from the model |
| `Fields`, `Signing`, `Refusal` | The values of a card, the keys of a back office, a reason that people may read |

The model gets three tools instead of hundreds: `readActions` finds an action, `useAction` reads with it, `proposeAction` prepares its card. So the owner turns an action on or off on the Wisp page of the platform, without the Console.

- **Level.** An action that declares itself read only runs at once. Every other one is a card, also when its author forgot to say what it is.
- **Off at first.** `ActionCard::isRisky` turns off what deletes, or touches payments, access or settings.
- **Value before and undo.** The engine looks for the action of the same extension that reads one such thing by its ID. With it, the card shows the former value, the card goes out of date when the thing changed, and undoing sends the former values. Without it, the card says that Wisp cannot take the change back.
- **IDs become names on the card.** The person reads "Customer: Mina Okafor" where the model only wrote an ID.
- **Hidden is by the name of the field.** `Contacts` knows usual names of fields, and finds e-mails and phone numbers in any text. A name written in a free text can still pass. The owner turns such an action off.
- **Rights.** Each action checks the signed-in person itself. In PrestaShop, an action of another module needs the right on the screen that it is about, or the owner when no screen fits.

## The PrestaShop module

`packages/connector/prestashop/wispembed/` follows the same contract on PrestaShop 9.

| Class | Role |
| --- | --- |
| `ShopActions` | The everyday actions: products, stock, sales, orders, promo codes. They are declared like those of any module |
| `DeclaredTools` | The actions that other modules declare. They run in the shop: no server is called |
| `Proposals`, `Store` | The cards, the log and undo |
| `Storefront`, `Basket` | What visitors read, and their own basket |
| `Connection` | The link with Wisp |
| `API` | The routes. The staff ones are an admin controller, so PrestaShop checks the session, the token and the right first |

The address of a PrestaShop back office is a secret of the shop. The Console therefore sends the person back to a page of the shop. A signed cookie, given by the back office, proves there that this browser started the connection, and shows the Assistant to the team before visitors see it.

## The WordPress extension

One class per subject, in `wordpress/wisp-embed/src/`. WooCommerce is optional: `Site::isShop` says whether it is there, and the pack is `woocommerce` or `wordpress`.

| Class | Role |
| --- | --- |
| `Connection` | The link with Wisp: keys, Staff Pass, shown or hidden |
| `Admin`, `Site` | The Wisp page of WordPress, and the script and the preview bar on the shop |
| `Routes` | The contract, plus `shown` and `content` for the Console |
| `Shop`, `Storefront` | What the team and the visitors may read in a shop |
| `Actions`, `Content` | The list of actions for the engine, and the actions on pages and comments that this extension adds to the registry |
| `Proposals`, `Change` | The cards, the log and undo. `Change` is the interface of a family of changes |
| `ProductChanges`, `Sale`, `Sales`, `NewProducts`, `Orders`, `Coupons`, `TakeBack` | The families |
| `Visitors` | The waiting list, its messages and the rate limit |
| `Prices` | The price history, for the lowest price of 30 days |
| `Edits` | A product page left open does not undo an approved change |
| `Store` | The tables, and their upgrade when `VERSION` changes |

Rules that are easy to break:

- **Stock.** WooCommerce holds one stock per product, or one per variation. When the versions of a product are plain attributes, nobody knows how many of one version are left. `Storefront::sharedStock` says so to the model.
- **Personal data.** `Orders::facts` goes to the model, so it has no buyer and no free text that a buyer wrote. `Orders::linesToPack` has them, and goes to the card only.
- **Shown or hidden.** After a connection, only people who may manage the shop get the script. `Connection::show` changes it and empties the common page caches. A visitor who already has a page open keeps the Assistant. **Pause it** in the Console stops it everywhere.
- **Tools.** When a pack changes its tools or its prompt, raise `TOOLS_VERSION` in `wisp-embed.php`. Connected shops then offer **Update my assistants**. Raise `VERSION` too when `Store` changes a table.

### Connection

1. WordPress draws a key pair and a state, seals the secret key with its own salts, and opens `<console>/connect?request=…`. The request holds the public key, the origin, the return address and the pack.
2. The Member signs in. The Console creates or updates both Assistants, the Knowledge Base from `wisp/v1/content`, the appearance and the installation.
3. The Member approves the Back-Office Key with a passkey or the enrollment key.
4. The Console goes back to WordPress with the IDs and the state. WordPress stores the connection only for the same person, once, and within the hour.

A connection keeps its progress in the browser, so a reload goes on from the last finished step. An update keeps the look, the limits and the Conversations, and replaces the prompt and the tools.

## Self-service

`SELF_SERVICE_MONTHLY_TOKENS` turns it on. Without it, an Operator approves each Organization.

1. The Console creates the Clerk Organization and the enrollment key pair in memory, and requests the Organization at Wisp.
2. The person registers a passkey, signed by that key.
3. `POST /v1/self-service/activations` links the Console and approves the Organization with the small limit. The signature covers the Clerk Organization and the person, and the Console token must name the same two.
4. The Organization is now `passkey_owned`. The first key keeps working for 15 minutes, so that the open page can finish connecting the shop.

One person starts 3 Organizations at most, and the service accepts 20 an hour for everybody. `POST /v1/key-takeovers` replaces the passkey as owner with two key files that the person saved. `POST /v1/limit-requests` asks the Operator for more.

Clerk ignores `organizationId` in `getToken` when a JWT template is given. The Console calls `setActive` before the activation for that reason.

## House Style

One record per Organization, at `/v1/house-style`. It has the name at the foot of the widget, the rules of each Assistant, the limit of a new site and the Assistant whose look is copied.

- The rules are a last section of the prompt, `## House rules`, which `packages/console/src/houseRules.ts` writes and removes.
- A new site starts with the House Style. Existing Assistants change only when the Member asks for it on the form.
- The name is public. `readMadeBy` adds it to what the panel host reads.

The page **Sites** joins the installations, the Assistants, the usage and what each shop answers on `wisp/v1/shown` (`sitesOverview.ts`, `shownSites.ts`). It shows one line per address: the installation that is on now, or the last one that was.

## What is stored, and what the model sees

| Data | Where | Model |
| --- | --- | --- |
| Conversations, prompts, appearances, House Style | The service, sealed with the key of the Organization | Its own Conversation and prompt |
| Products, prices, stock, orders without buyers | WooCommerce | Yes, through a read |
| Name, address, e-mail and free text of a buyer | WooCommerce | No. They are only on the card |
| Contacts of the waiting list | `wispRequests` in WordPress | No. It gets counts and languages |
| Enrollment and recovery keys | Files of the Member | No |

IDs, times, limits and token counts are not sealed. Read [guarantee.md](organizations/guarantee.md) before you say anything about privacy to somebody outside.

## Add something

**A tool for the team in WooCommerce.** Declare it in `src/packs/woocommerce.ts` with its level. For a change, add it to a family or write a class that implements `Change`, and register its tools in `Proposals::FAMILIES`. The interface says what each method must do. Raise `TOOLS_VERSION`. Add a check to `scripts/changesCheck.ts`.

**An action for one platform.** In WordPress, register an ability: the engine finds it. In PrestaShop, add it to `ShopActions`. Name it after what it is about, such as `product-update` beside `product-get`, so that the engine finds the value before.

**A kind of business.** Add a pack to `src/packs/` and to `src/packs.ts`. Answer the contract in the back office. `node/engine.ts` does it for an example, and `demo/` has six.

**A tool that works on every site.** Declare it in `src/shared/pageTools.ts`, run it in `src/loader/pageActions.ts`, and keep the loader under 24 KiB gzipped. The build checks it.

**A back office other than WordPress.** Implement the routes, keep a Back-Office Key on the server, and mount the panel with `src/staff/mountStaffPanel.tsx`.

## Limits known today

- The panel host has no deployment yet. `panelHost.ts` is written for one, and only the local stack runs it.
- **Hide it from visitors** does not reach pages that are already open.
- A restock message is one text for everybody who waits. The greeting, the subject and the last line follow the language of each person.
- A passkey that is not synchronized is lost with its device. The Console says it and offers the key files.
- Self-service has the two limits above and no other protection against abuse.
- The WordPress extension and the PrestaShop module write in English. Their staff panel also exists in French.
- The PrestaShop module does not tell people that a product is back, and was tried on version 9.2 only.
- An extension can declare a wrong hint, such as a change marked as a read. The engine trusts that hint, and the owner can turn the action off.
