import { createRoot } from "react-dom/client";
import { cases } from "../cases.js";
import type { DemoCase } from "../cases.js";
import { loadConfig } from "../demoConfig.js";
import { caseArt } from "./art.js";
import "../wisp.css";
import "./home.css";

const steps = [
  ["The browser checks the enclave", "Before a word leaves the page, the SDK verifies the hardware it talks to. Nobody else can read the conversation: not you, not Wisp, not the model provider."],
  ["The assistant calls your functions", "You hand over ordinary functions of your page. The model asks, the page runs them, and the page has the last word."],
  ["Your backend only mints tokens", "One route with an API key. No model keys, no prompts in the bundle, no AI code in your product."],
];

/* The idea in one picture: the page with its functions, the enclave with the brain, and the calls between them. */
function Diagram() {
  return (
    <div className="diagram" aria-label="The brain in the enclave calls the functions of your page over an encrypted channel">
      <div className="node nodePage">
        <span className="nodeLabel">Your page</span>
        <code>look()</code>
        <code className="hot">drawLevels()</code>
        <code>placeOrder()</code>
      </div>
      <div className="wire">
        <span className="wireText">call</span>
        <span className="wireLine toPage" />
        <span className="wireLine toBrain" />
        <span className="wireText">result</span>
        <span className="wireLock">encrypted · verified by the browser</span>
      </div>
      <div className="node nodeBrain">
        <span className="nodeLabel">Wisp enclave</span>
        <span className="brain">brain</span>
        <span className="nodeNote">nobody can look inside</span>
      </div>
    </div>
  );
}

function Card({ item, index }: { item: DemoCase; index: number }) {
  return (
    <a className="case" href={item.path} style={{ animationDelay: `${0.15 + index * 0.08}s` }}>
      <span className="caseArt">
        {caseArt[item.key]}
        <code className="caseCall">{item.call}</code>
      </span>
      <span className="caseBody">
        <span className="caseKind">{item.kind}</span>
        <span className="caseTitle">{item.title}</span>
        <span className="caseLine">{item.line}</span>
        <span className="caseOpen">Try it →</span>
      </span>
    </a>
  );
}

function Home({ available }: { available: DemoCase[] }) {
  return (
    <main className="home">
      <header className="hero">
        <div>
          <p className="eyebrow">Wisp Embed · live demos</p>
          <h1>
            A private brain
            <br />
            for your product.
          </h1>
          <p className="heroText">An AI assistant that works by calling your page's own functions, inside an enclave nobody can read.</p>
        </div>
        <Diagram />
      </header>
      <section className="cases">
        {available.map((item, index) => (
          <Card key={item.key} item={item} index={index} />
        ))}
      </section>
      <section className="steps">
        {steps.map(([title, text], index) => (
          <div key={title} className="step">
            <span className="stepNumber">{index + 1}</span>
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
