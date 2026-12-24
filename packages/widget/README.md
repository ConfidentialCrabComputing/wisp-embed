# Wisp Embed widget

One script puts a public Assistant on a website: a small loader, and a panel that Wisp hosts in its own frame.

## Run it on this machine

It needs Docker, and an env file with the Clerk development values and the wisp-proxy credential (see `packages/demo/README.md`).

```sh
pnpm local up --env-file /path/to/.env
```

This starts everything, with the back offices and a WooCommerce shop. [docs/local-setup.md](../../docs/local-setup.md) has the other commands and what to do after a change.

| Address | What it is |
| --- | --- |
| `http://localhost:5190/install` | The Console: every site, and **New installation**. Each Assistant has the tabs **Instructions**, **Knowledge**, **Appearance**, **Install** and **Settings** |
| `http://localhost:4511` | F/8 Supply, a camera shop: `block` |
| `http://localhost:4512` | bob studio, a hair salon: `teaser` |
| `http://localhost:4513` | Lea & Theo, a wedding planned by Maison Olivier: `bar` |
| `http://localhost:4514` | orbit, music software with a help center: `search` |
| `http://localhost:4515` | Linden Vet Clinic: `side` |
| `http://localhost:4516` | Ferrand Adeyemi, a law firm: `bubble` |
| `http://localhost:4511/office` | The back office of the shop. Each example has its own under `/office` |
| `http://localhost:4501/produits/boitier-orion-m2` | Plain test shop in French |
| `http://localhost:4502/bikes/harbour-7` | Plain test shop in English; add `/inline` for the placement inside the page |
| `http://localhost:4501/difficile` | A page that fights any added element |
| `http://localhost:4400` | The panel host, which serves the script |

Assistants, keys and Conversations stay between runs, in the database `wisp_embed_widget` and in `.local/real.json`. `--scripted` answers with a fixed model in a separate database. `--no-console` leaves the Console out. The local service lets a person start an Organization alone, with 4 million tokens a month: sign in to the Console with another e-mail to see it.

`pnpm --filter @wisp-embed/widget guide` starts a guide on `http://localhost:4500`, in French: every address with its state, trials to tick, the six formats side by side, and the documents with a search. It runs without the stack, and then shows how to start it.

## Put it on your own local site

1. In the Console, open **Install**, then **New installation**. Enter the address of the site, such as `http://localhost:3000`.
2. Add documents in **Knowledge**, choose the look in **Appearance** and publish it, then select **Turn it on** in **Install**.
3. Copy the script from **Install** and paste it before `</body>`.
4. Open the site with `#wisp-check` at the end of the address to test each step.

The site must be on `http://localhost:<port>` or on HTTPS. An address such as `http://client.local` is refused.

## The formats

Choose one in **Appearance**, publish, and reload the site: the script on it stays the same.

| Format | `#wisp-format=` | Where it shows |
| --- | --- | --- |
| Bubble | `bubble` | A round button in a corner |
| Bubble with a message | `teaser` | The bubble with a card that says what it is for, until it is closed or opened |
| Question bar | `bar` | A field at the bottom of the page |
| Side panel | `side` | A tab on the edge, then a full-height panel over the page |
| Block in the page | `block` | A card in the content: in `[data-wisp-block]`, else at the chosen selector, else after a WooCommerce or Shopify purchase form, else at the end of the main content. A page without any of these gets the bubble |
| Search | `search` | A search button, the `/` key, and the site's own search button when its selector is set |

Add `#wisp-format=bar` to the address of any page of the site to try a format without publishing it. **Its own page** is a separate choice: a link on the panel host, without any script.

In one tab, the Conversation follows the End User from page to page, and a panel left open opens again without taking the focus. On a phone, and with `search`, it stays closed so that it never covers the new page. A block goes on as the bubble on pages without a purchase form or a chosen place. A new tab starts on the welcome, with **Resume**.

On every site, the widget rises above banners and menus fixed at the bottom, comes back after a page change without a load, opens from any element with `data-wisp-open`, and leaves a phone screen while a field of the site is used. The button moves up when it would cover a button of the page. Up to 900 px wide, every format opens as a sheet from the bottom, except **Search**, which stays at the top. The fields of the closed bar and block are buttons: the End User types in the panel's frame, never in the site's page.

## What it does on the page

The script brings Client Tools that work on any site, without any code of the site. An Assistant uses the ones it declares. In the Console, **Install** turns them on and off with **Let it act on the site**, and `src/shared/pageTools.ts` holds them with their rules.

| Client Tool | What it does |
| --- | --- |
| `openPage` | Opens a page of this site once the answer is finished, and can point at words there. The conversation goes on |
| `showOnPage` | Scrolls to words of the open page and lights them up |
| `offerChoices` | Shows answers to press |
| `readLinks`, `readForms` | Read the links, and the names of the fields. Never what was typed |
| `fillFields` | Fills fields, with **Undo**. It sends nothing, and leaves passwords, cards and consent boxes alone |
| `pressButton` | Presses a button once the End User agrees on a card. For a button that pays, orders or deletes, it only shows where it is |

`openPage` never leaves the site, and refuses addresses that sign out, delete or belong to an administration. It drops the query, since one can change something. Where the panel does not open again by itself, such as on a phone, the last words of the Assistant stand beside the button on the new page.

A site adds its own with `Wisp.registerTool(name, { run, card, view })`, and the Assistant must declare a Client Tool of the same name.

- `run(args)` does it and returns what the model reads. Without `card`, it starts at once: keep that for what the End User asked for and can take back.
- `card(args)` shows a card first, and `run` starts only once the End User confirms. A row with a `name` and `editable: true` can be changed on it. The contact typed there goes to the site, never to the model. The card stays as a receipt.
- `view(result, { args, locale })` shows something once it ran: `{ title, items, note, buttons }`. An item has a `title`, a `detail`, a `price`, an `image` by its address, and `buttons`. A button is `{ label, say }`, which answers for the End User, or `{ label, tool, args }`, which runs a registered tool without the model. The model is told what was pressed.

See [the connector](../connector/README.md).

`http://localhost:4501/difficile` is an example page with aggressive styles, a cookie banner and replaced content.

## Script attributes

The Console's script needs none. An attribute wins over the published appearance.

| Attribute | Value |
| --- | --- |
| `data-format` | A name of the table above |
| `data-target`, `data-height` | A CSS selector that receives the block, and the height of its conversation in pixels |
| `data-icon`, `data-color`, `data-position` | `chat`, `sparkle`, `scissors`, `heart` or `camera`; `#rrggbb`; `bottom-right` or `bottom-left` |
| `data-label` | Text of the closed bubble, tab or search button |
| `data-locale` | `en` or `fr`. Without it, the widget follows the browser |
| `data-offset-x`, `data-offset-y` | Distance to the edges in pixels |

Before anyone opens it, the site requests the script and nothing else: the panel host writes the published settings into it. The format with a message reads and writes one `sessionStorage` entry, to keep a closed message away during the visit.

## Page API

```js
Wisp.open();
Wisp.close();
Wisp.toggle();
Wisp.destroy();
Wisp.setContext({ product: "Orion M2", variant: "Kit" });
Wisp.sendMessage("Is this in stock?");
Wisp.setQuestions(["Will it fit my camera?", "Can I return it?"]);
Wisp.remove();
```

`setContext` holds until the address changes. `sendMessage` prepares a draft that the End User sends. `setQuestions` replaces the suggested questions of this page, like `<meta name="wisp-questions" content='["Will it fit my camera?"]'>` does without a script. With one tag per language, such as `lang="fr"`, the panel takes its own. A question of the page fills the field, and the End User sends it. `remove` takes the widget off the page and forgets that it was open, for a site that has just disconnected.

## The look

The five themes, their images, icons and measures come from the Figma page "Embed / Chat appearance". `packages/protocol/src/themes.ts` holds their colors, font and corners, and `src/assets/` their files. The look belongs to the Assistant and is the same on all its sites.

## What the Assistant reads

With page reading on, the loader reads the page when the End User sends a message: title, path without query, description, schema.org products and the text of `main` or of the chosen selector. It leaves out forms, buttons, navigation, mini carts and anything marked `data-wisp-ignore`. It reads nothing on a cart, checkout, account or sign-in page. Text that the page hides with CSS, such as a closed tab, is read.

## Check it

```sh
pnpm --filter @wisp-embed/widget test
pnpm --filter @wisp-embed/widget build
pnpm --filter @wisp-embed/widget local --scripted --no-console --env-file /path/to/.env
pnpm --filter @wisp-embed/widget exec tsx --require ../service/tests/helpers/zstdShim.cjs scripts/browserCheck.ts
```

The build fails when the loader is over 24 KiB gzipped, or when a release build holds a local address or turns verification off.
