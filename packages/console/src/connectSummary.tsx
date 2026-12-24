import type { StarterPack } from "@wisp-embed/connector/pack";
import { ConnectReview } from "./connectReview.js";

/** The two Assistants of a shop in a few words, with everything they can do one press away. */
export function ConnectSummary({ pack, limits }: { pack: StarterPack; limits?: { tokensPerDay?: number; tokensPerMonth?: number } }) {
  return (
    <div className="connect-summary">
      <div className="connect-parts">
        <section>
          <h3>One on your site, for visitors</h3>
          <ul>
            <li>It answers from your pages, your products and your live stock.</li>
            <li>It shows products and fills the basket. It never orders and never pays.</li>
            <li>It never sees an order or a client.</li>
          </ul>
        </section>
        <section>
          <h3>One in WordPress, for you and your team</h3>
          <ul>
            <li>It reads your orders and your stock, never the name of a buyer.</li>
            <li>It prepares prices, sales, texts and messages.</li>
            <li>It changes nothing alone: a person approves each change.</li>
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
