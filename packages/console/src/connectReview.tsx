import { publicToolsOf, staffToolsOf } from "@wisp-embed/connector/pack";
import type { PackTool, StarterPack } from "@wisp-embed/connector/pack";
import type { Assistant } from "./assistantForm.js";
import { conversationsIn, publicLimits, rewrittenBy } from "./connectSteps.js";
import type { Choice } from "./connectSteps.js";
import type { ConnectRequest } from "./connectRequest.js";
import { formatCount } from "./formatting.js";
import { ChoiceTiles } from "./methodTiles.js";
import type { FoundSite } from "./siteInstallations.js";

const everySite = {
  openPage: "opens the right page, or points at the right place",
  showOnPage: "opens the right page, or points at the right place",
  readLinks: "the public pages of your site",
  offerChoices: "offers answers to press",
  readForms: "the names of the fields of a form, never what is typed",
  fillFields: "fills a form with what the visitor said, without sending it",
  pressButton: "a press on a button of your site",
};

const everyBasket = {
  readStock: "the stock and the prices of your products",
  showProducts: "shows your products, with their picture and their price",
  addToCart: "fills and changes the basket",
  readCart: "the basket of the visitor, on their own screen",
  changeCart: "fills and changes the basket",
  applyCoupon: "uses a promo code that the visitor gives",
};

const everyTeam = {
  readActions: "what your other extensions let it do, as you choose in WordPress",
  useAction: "what your other extensions show, without names and contacts",
  proposeAction: "a change with one of your other extensions, or on a page",
  openScreen: "opens the right screen of WordPress",
  readActivity: "the changes made with Wisp",
  undoChange: "taking back a change made with Wisp",
};

const plainWords: Record<string, Record<string, string>> = {
  woocommerce: {
    ...everyBasket,
    requestRestock: "a request to be told when a product is back",
    ...everySite,
    readProducts: "your products: stock, prices, sales",
    readRequests: "how many people wait for a product, never who",
    readSales: "your orders: products, amount and state, never the buyer’s name",
    readProductSheet: "the page of a product",
    proposeStockChange: "a change of stock or price",
    proposePriceChange: "a change of stock or price",
    proposeSale: "a sale, with its start and its end",
    proposeSaleEnd: "a sale, with its start and its end",
    proposePublication: "the text of a product, or taking it off the site",
    draftProductText: "the text of a product, or taking it off the site",
    draftRestockMessage: "a message to the people waiting",
    readOrder: "your orders: products, amount and state, never the buyer’s name",
    shipOrder: "an order marked as shipped, or put on hold",
    holdOrder: "an order marked as shipped, or put on hold",
    draftOrderNote: "a note to the buyer of an order",
    readCoupons: "your promo codes",
    proposeCoupon: "a promo code, or the end of one",
    endCoupon: "a promo code, or the end of one",
    proposeNewProduct: "a new product, created as a draft",
    proposeSales: "one sale over several products",
    ...everyTeam,
  },
  wordpress: { ...everySite, ...everyTeam },
  prestashop: { ...everySite, ...everyBasket, ...everyTeam, readActions: "what PrestaShop and your other modules let it do, as you choose there", proposeAction: "a change in your shop, or with one of your other modules", openScreen: "opens the right screen of PrestaShop" },
};

const firstSentence = (text: string) => text.split(". ")[0]?.replace(/\.$/, "") ?? text;

function plainList(pack: StarterPack, tools: PackTool<string>[]): string[] {
  return [...new Set(tools.map((tool) => plainWords[pack.key]?.[tool.name] ?? firstSentence(tool.description)))];
}

function PlainList({ title, lines }: { title: string; lines: string[] }) {
  return (
    <div>
      <h5>{title}</h5>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

function Details({ tools }: { tools: PackTool<string>[] }) {
  return (
    <details>
      <summary>Every detail</summary>
      <ul>
        {tools.map((tool) => (
          <li key={tool.name}>{firstSentence(tool.description)}.</li>
        ))}
      </ul>
    </details>
  );
}

/** What each of the two Assistants reads and prepares, side by side and never mixed. */
export function ConnectReview({ pack, limits = publicLimits }: { pack: StarterPack; limits?: { tokensPerDay?: number; tokensPerMonth?: number } }) {
  const levels = (tools: PackTool<string>[], ...wanted: string[]) => plainList(pack, tools.filter((tool) => wanted.includes(tool.level)));
  const day = conversationsIn(limits.tokensPerDay ?? publicLimits.tokensPerDay);
  const visitorTools = publicToolsOf(pack);
  const month = conversationsIn(limits.tokensPerMonth ?? publicLimits.tokensPerMonth);
  return (
    <div className="connect-parts">
      <section>
        <h4>On your site, for visitors</h4>
        <p className="connect-promise">It never sees an order or a client.</p>
        <PlainList title="It reads" lines={[...new Set(["the public pages of your site", ...levels(visitorTools, "read")])]} />
        <PlainList title="It does, when the visitor asks" lines={levels(visitorTools, "act")} />
        <PlainList title="It prepares, and the visitor confirms" lines={levels(visitorTools, "request")} />
        <p>It never orders and never pays.</p>
        <p className="helper-text">
          It can hold about {formatCount(day)} conversations a day and {formatCount(month)} a month, all visitors together. After that, it asks them to come back later.
        </p>
        <Details tools={visitorTools} />
      </section>
      <section>
        <h4>In your back office, for your team</h4>
        <p className="connect-promise">It changes nothing alone: a person approves each change.</p>
        <PlainList title="It reads" lines={levels(staffToolsOf(pack), "read").filter((line) => line !== "the page of a product")} />
        <PlainList title="It does, when someone asks" lines={levels(staffToolsOf(pack), "act")} />
        <PlainList title="It prepares, and your team approves" lines={levels(staffToolsOf(pack), "draft", "change")} />
        <Details tools={staffToolsOf(pack)} />
      </section>
    </div>
  );
}

function OldInstructions({ assistant }: { assistant: Assistant }) {
  return (
    <details>
      <summary>Read or copy the text of {assistant.document.name}</summary>
      <pre>{assistant.document.prompt.template}</pre>
    </details>
  );
}

/*
 * What to do with the Assistants that an earlier connection of this site
 * left. Keeping them is the default. When their instructions differ from
 * those of the extension, the Member reads it here, before anything changes.
 */
export function EarlierAssistants({ found, pack, request, choice, onChoice }: { found: FoundSite; pack: StarterPack; request: ConnectRequest; choice: Choice; onChoice: (choice: Choice) => void }) {
  const { kept, other } = found;
  if (!kept) {
    return (
      other && (
        <p className="message">
          Your site already shows another assistant, “{other.document.name}”. It stays: visitors will see both until you remove its script from your site.
        </p>
      )
    );
  }
  const rewritten = rewrittenBy(pack, request, kept);
  return (
    <div className="connect-earlier">
      <p>
        <strong>This shop was connected before.</strong>
      </p>
      <ChoiceTiles<Choice>
        label="The assistants of this shop"
        value={choice}
        onChange={onChoice}
        choices={[
          { key: "keep", title: "Keep the assistants you have", detail: "They get what is new in the extension. Their look, their limits and their past conversations stay." },
          { key: "new", title: "Create new ones", detail: "Two more assistants, with new settings. The old ones stay at Wisp, with their conversations." },
        ]}
      />
      {choice === "keep" && rewritten.length > 0 && (
        <div className="message">
          <p>
            <strong>Their instructions will be replaced by those of the extension.</strong> If someone in your team wrote their own, copy the text first.
          </p>
          {rewritten.map((assistant) => (
            <OldInstructions key={assistant.assistantID} assistant={assistant} />
          ))}
        </div>
      )}
    </div>
  );
}
