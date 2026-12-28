# Connector

Connects an Assistant on a site and an Assistant in the back office to the system that a business already uses. The first one answers visitors from live facts and sends their confirmed requests. The second one says what needs attention and prepares changes. A person approves each change.

## Try it

`pnpm local up --env-file /path/to/.env` starts six example businesses and a WooCommerce shop, see [docs/local-setup.md](../../docs/local-setup.md). Each has a site and a back office on the same address, under `/office`. Choose a name to sign in. **Reset the example data** starts over.

To connect the shop:

1. Open `http://localhost:8480/wp-admin` (`owner` / `owner`), then **Wisp**, then **Connect to Wisp**.
2. The Console shows what both Assistants may do. Select **Set up my shop**. A new person confirms with a fingerprint, a face or the code of the device. The Organization of the local stack asks for the enrollment key file that the stack printed.
3. You are back on the shop, where only its team sees the Assistant. **Show it to my visitors** shows it to everybody.

F/8 Supply (`http://localhost:4511`) and this shop are one business. WooCommerce holds the products, the prices, the sales, the stock, the people waiting, the messages and the orders. A change in one back office appears in the other one, and on both sites. Suppliers, costs, trade-ins and questions exist in F/8 Supply only. Start the shop before the local stack: without it, F/8 Supply uses its own data.

Every e-mail of the shop arrives in the local mailbox at `http://localhost:8025`.

`docker compose -f packages/connector/wordpress/compose.yaml down -v` removes the shop.

## Parts

| Path | What it is |
| --- | --- |
| `src/packs/` | The starter packs, one per kind of business |
| `src/contract.ts`, `src/connectorRoutes.ts` | What a back office answers: reads, proposals, activity log, requests |
| `src/staff/` | The staff panel and the proposal card, the same in every back office |
| `node/` | The contract on Node, for the examples, with their outbox |
| `demo/` | The six example businesses |
| `src/office/` | The back office of the examples |
| `demo/f8Shop.ts`, `wordpress/bridge.php` | The link between F/8 Supply and the local shop. Not part of the extension |
| `wordpress/wisp-embed/` | The contract on WordPress, with or without WooCommerce |
| `prestashop/wispembed/` | The contract on PrestaShop |
| `php/` | The engine that both share. The build copies it into each one |

## The basket

In a shop, the public Assistant shows real products, fills and changes the basket, and takes it back. On WooCommerce, `src/site/cart.ts` uses the Store API of the shop, which checks stock, versions and prices. Another shop gives its own basket before the scripts of the connector:

```js
window.wispCart = { read, add, set, coupon };
```

`read()` gives `{ lines, total, cartPage, checkoutPage }`, `add(productID, quantity, choice)` and `set(lineID, quantity)` change it, and `coupon(code)` is optional. `demo` shows one in `packages/widget/demo/sites/public/f8.js`.

## Rules

- The Assistant acts. A tool of the level `act` runs at once in the browser, for what the person asked and can take back: open a page or a screen, fill the basket. The tools of the script itself come with every public Assistant, see [the widget](../widget/README.md).
- Money and messages wait for a person. Nothing orders or pays: the Assistant leads to the payment page.
- A tool reads, drafts or changes. A draft and a change are stored as a proposal, and nothing is written before a person approves it.
- A card shows whom it is about and who receives a message. That part is for the person only: the Assistant gets the title and the note, never a contact.
- A card can have two ways to approve, such as **Approve and send** or **Keep as a draft**. The back office refuses an approval that names neither.
- **Not now** leaves the subject as it is. Refusing a request is another action, which tells the person.
- An action that a role does not allow stays visible, with the name of who can do it.
- The card comes from the business system, never from the text of the model.
- A proposal is applied once. It is out of date when what it would change has changed: the card then prepares itself again and shows the new facts, and the person presses once more.
- One live card for one thing. A new card with the same tool and the same IDs takes the place of the one that waited.
- Cards of one answer that do the same thing can be approved together. Each one is checked and logged on its own.
- Every back office has `readActivity` and `undoChange`: the Assistant reads what was done and prepares taking it back as a card.
- The business system checks the rights of the signed-in person on each step.
- Contact details never reach a model.
- The staff Assistant knows which screen is open, so "change the price" on a product page needs no name.
- A change that writes to someone leaves the message in the outbox. The activity log says that an e-mail left only once it did. A person who only gave a phone number becomes a call to make, in Requests. Such a change cannot be undone.
- A business can state what must never exist, such as two appointments at one time. The engine checks it after each change and each undo.
- A browser keeps the ID of the last request it sent. With it, a visitor can change or cancel that request, or the appointment that came out of it, and nobody else can.
- Text of a visitor is refused when it is too long, never cut: an allergy can be at the end.
- An order carries the total that the buyer saw. Another total is refused. Asking again with the same ID never orders twice.
- Saving a WordPress product page that was open before an approval keeps the approved values. A field that the person changed on the page wins.
- After a connection, the extension prints the script of the site only for people who may manage the shop, and tells caches to keep out of these pages. The Assistant itself has public access on, so the promise is that no page gives it to visitors, not that it is locked. **Hide it from visitors** takes the script off every page. **Pause it** in the Console stops it everywhere. A reconnection keeps the choice.
- **Disconnect** opens the Console, where the owner confirms. The shop stays connected until then, so cancelling changes nothing. After that, both Assistants are gone, also from pages that are open. **Turn off here only** does it without the Console, for the day it cannot be reached.
- A sale card names the lowest price of the last 30 days, since a shop in the European Union may cross out no other price. When the regular price is higher than that, the card offers to cross out the lowest price, or the higher one as a deliberate second choice. The extension records prices from the day it is installed.
- The back office signs a Staff Pass with its Back-Office Key. The browser trades it for a Session Token on the verified channel, so a server in PHP never has to open that channel.

## Checks

```sh
pnpm --filter @wisp-embed/connector test
pnpm --filter @wisp-embed/widget exec tsx scripts/businessCheck.ts
```

The second one needs the local stack with `--scripted`. The checks of the extension and of the link change a whole shop, so they run on a second one, new and in this order:

```sh
export COMPOSE_PROJECT_NAME=wisp-embed-shopcheck WISP_SHOP_PORT=8481 WISP_MAILBOX_PORT=8026
packages/connector/wordpress/setup.sh
pnpm --filter @wisp-embed/connector exec tsx scripts/shopCheck.ts
pnpm --filter @wisp-embed/connector exec tsx scripts/linkCheck.ts
```

## Known limits

- The examples have no real sign-in and take no payment. Their e-mails go to the local mailbox, which starts with the shop. Without it, they wait under **E-mails that did not leave**.
- A shop that is already connected keeps the tools and the prompt of the day it connected. After an update of the extension, the Wisp page offers **Update my assistants**: the Console brings the same Assistants up to date.
- The WordPress extension writes in English. Its staff panel also exists in French.

## Hooks of the extension

Another plugin of the shop can add what WooCommerce does not know.

| Filter | Gives |
| --- | --- |
| `wisp_embed_product_facts` | More facts of a product for the staff Assistant, such as `onOrder` |
| `wisp_embed_expected` | The day the next delivery of a product is expected |
| `wisp_embed_choices` | The versions of a product between which a buyer must choose |
