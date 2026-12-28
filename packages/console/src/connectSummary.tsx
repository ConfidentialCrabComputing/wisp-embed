import type { StarterPack } from "@wisp-embed/connector/pack";
import { ConnectReview } from "./connectReview.js";

const shopWords = {
  place: "WordPress",
  visitors: ["It answers from your pages, your products and your live stock.", "It shows products and fills the basket. It never orders and never pays.", "It never sees an order or a client."],
  team: ["It reads your orders and your stock, never the name of a buyer.", "It prepares prices, sales, texts and messages.", "It changes nothing alone: a person approves each change."],
};
const siteWords = {
  place: "WordPress",
  visitors: ["It answers from the pages of your site.", "It opens the right page and fills your forms with what people say. They send it themselves.", "It never sees who your clients are."],
  team: ["It works with your pages, your comments and your other extensions.", "You choose there what it may read and prepare. Names and contacts stay hidden from it.", "It changes nothing alone: a person approves each change."],
};

const prestaShopWords = {
  place: "PrestaShop",
  visitors: shopWords.visitors,
  team: ["It reads your orders and your stock, never the name of a buyer.", "It prepares prices, stock, sales and promo codes, and what your other modules allow.", "It changes nothing alone: a person approves each change."],
};

function wordsOf(pack: StarterPack): typeof shopWords {
  if (pack.key === "wordpress") {
    return siteWords;
  }
  if (pack.key === "prestashop") {
    return prestaShopWords;
  }
  return shopWords;
}

/** The two Assistants of a site in a few words, with everything they can do one press away. */
export function ConnectSummary({ pack, limits }: { pack: StarterPack; limits?: { tokensPerDay?: number; tokensPerMonth?: number } }) {
  const { place, visitors, team } = wordsOf(pack);
  return (
    <div className="connect-summary">
      <div className="connect-parts">
        <section>
          <h3>One on your site, for visitors</h3>
          <ul>
            {visitors.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
        <section>
          <h3>One in {place}, for you and your team</h3>
          <ul>
            {team.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      </div>
      <details>
        <summary>Everything they can read and do</summary>
        <ConnectReview pack={pack} limits={limits} />
      </details>
    </div>
  );
}
