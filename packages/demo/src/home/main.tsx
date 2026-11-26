import { createRoot } from "react-dom/client";
import { cases } from "../cases.js";
import type { DemoCase } from "../cases.js";
import { loadConfig } from "../demoConfig.js";
import "../wisp.css";
import "./home.css";

const facts = [
  ["The page checks the enclave", "Before a word leaves the browser, the SDK verifies the hardware quote of the service it talks to. Nobody outside the enclave can read the conversation: not the product, not Wisp, not the model provider."],
  ["The Assistant calls the page's functions", "The product hands over ordinary functions of its own page. The model asks, the page runs them and has the last word. No access to the product's systems is given to anyone."],
  ["The backend only mints tokens", "One route holds the API key and gives the page short-lived Session Tokens. There is no AI code in the product: no model keys, no prompts in the bundle, no orchestration."],
];

function Card({ item, index }: { item: DemoCase; index: number }) {
  return (
    <a className="case" href={item.path} style={{ animationDelay: `${0.1 + index * 0.08}s` }}>
      <span className="caseNumber">{String(index + 1).padStart(2, "0")}</span>
      <span className="caseKind">{item.kind}</span>
      <h2>{item.title}</h2>
      <p>{item.text}</p>
      <ul>
        {item.shows.map((show) => (
          <li key={show}>{show}</li>
        ))}
      </ul>
      <span className="caseOpen">Open the demo →</span>
    </a>
  );
}

function Home({ available }: { available: DemoCase[] }) {
  return (
    <main className="home">
      <header className="hero">
        <p className="eyebrow">Wisp Embed · demos</p>
        <h1>
          A private brain
          <br />
          for your product.
        </h1>
        <p className="heroText">
          Each demo is a made-up product with an Embed Assistant inside. The model runs in a hardware enclave, and works by calling functions of the page it lives in. Pick one and try to break it.
        </p>
      </header>
      <section className="cases">
        {available.map((item, index) => (
          <Card key={item.key} item={item} index={index} />
        ))}
      </section>
      <section className="facts">
        {facts.map(([title, text]) => (
          <div key={title}>
            <h3>{title}</h3>
            <p>{text}</p>
          </div>
        ))}
      </section>
    </main>
  );
}

// Only the cases whose Assistant the backend knows are shown.
async function start(): Promise<void> {
  const root = document.getElementById("root");
  if (!root) {
    throw new Error("The page has no #root");
  }
  const config = await loadConfig();
  createRoot(root).render(<Home available={cases.filter((item) => config.assistants[item.key])} />);
}

void start();
