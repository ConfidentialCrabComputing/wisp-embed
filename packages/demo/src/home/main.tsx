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

/* The idea as one example, read left to right: you ask, the brain in the enclave decides, the page does it. */
function Diagram() {
  return (
    <div className="diagram" aria-label="You ask, the private brain decides which function to call, and your page runs it">
      <div className="beat">
        <span className="beatLabel">You ask</span>
        <span className="bubble">Show the key levels</span>
      </div>
      <span className="arrow" />
      <div className="beat beatBrain">
        <span className="beatLabel">Private brain</span>
        <svg className="lock" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M7 10V7a5 5 0 0 1 10 0v3" fill="none" stroke="currentColor" strokeWidth="2" />
          <rect x="4" y="10" width="16" height="11" rx="2.5" fill="currentColor" />
        </svg>
      </div>
      <span className="arrow" />
      <div className="beat">
        <span className="beatLabel">Your page does it</span>
        <svg className="miniChart" viewBox="0 0 120 56" aria-hidden="true">
          {[14, 30, 46, 62, 78, 94, 108].map((x, index) => (
            <rect key={x} className="miniCandle" x={x - 4} y={34 - index * 3 - (index % 2) * 6} width="8" height={12 + (index % 3) * 4} rx="1" />
          ))}
          <line className="miniLevel" pathLength={1} x1="2" x2="118" y1="14" y2="14" />
        </svg>
        <code>drawLevels()</code>
      </div>
    </div>
  );
}

function Card({ item, index }: { item: DemoCase; index: number }) {
  return (
    <a className="case" href={item.path} style={{ animationDelay: `${0.15 + index * 0.08}s` }}>
      <span className="caseArt">
        {caseArt[item.key]}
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
      <section className="steps">
        {steps.map(([title, text], index) => (
          <div key={title} className="step">
            <span className="stepNumber">{index + 1}</span>
            <h3>{title}</h3>
            <p>{text}</p>
          </div>
        ))}
      </section>
      <section className="cases">
        {available.map((item, index) => (
          <Card key={item.key} item={item} index={index} />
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
