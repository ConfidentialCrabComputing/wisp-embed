import { useState } from "react";
import { createRoot } from "react-dom/client";
import { cases } from "../cases.js";
import type { DemoCase } from "../cases.js";
import { loadConfig } from "../demoConfig.js";
import arrow from "./assets/arrow.svg";
import chevron from "./assets/chevron-prev.svg";
import circleCheck from "./assets/circle-check.svg";
import footerLogo from "./assets/footer-logo.svg";
import glowBottom from "./assets/glow-bottom.svg";
import glowTop from "./assets/glow-top.svg";
import illoPageDoesIt from "./assets/illo-page-does-it.svg";
import illoPrivateBrain from "./assets/illo-private-brain.svg";
import illoYouAsk from "./assets/illo-you-ask.svg";
import linkedin from "./assets/linkedin.svg";
import lock from "./assets/lock.svg";
import wispLogo from "./assets/wisp-logo.svg";
import x from "./assets/x.svg";
import { calloutLabels, shots } from "./shots.js";
import "../wisp.css";
import "./home.css";

const checks = ["Nobody can read the chat", "Runs your page’s own functions", "No AI code in your product"];

const steps = [
  ["The browser checks the enclave", "Before a word leaves the page, the SDK verifies the hardware it talks to. Nobody else can read the conversation: not you, not Wisp, not the model provider."],
  ["The assistant calls your functions", "You hand over ordinary functions of your page. The model asks, the page runs them, and the page has the last word."],
  ["Your backend only mints tokens", "One route with an API key. No model keys, no prompts in the bundle, no AI code in your product."],
];

/* The footer keeps the design's layout with the links the main site really has, as usewisp.io does. */
const site = "https://usewisp.io";
const footerColumns = [
  {
    title: "Product",
    links: [
      ["Features", `${site}/#features`],
      ["How it works", `${site}/#how-it-works`],
      ["Pricing", `${site}/#pricing`],
      ["FAQ", `${site}/#faq`],
      ["Blog", `${site}/blog`],
    ],
  },
  {
    title: "Legal",
    links: [
      ["Privacy Policy", `${site}/privacy`],
      ["Terms of Service", `${site}/terms`],
    ],
  },
];
const socials = [
  ["X", "https://x.com/usewisp_io", x],
  ["LinkedIn", "https://www.linkedin.com/company/usewisp/", linkedin],
];

function Header({ demo }: { demo: string }) {
  return (
    <header className="siteHeader">
      <a className="brand" href="/" aria-label="Wisp Embed">
        <img src={wispLogo} alt="" />
        <span>Embed</span>
      </a>
      <nav>
        <a href="#how">How it works</a>
        <a href="#demos">Demos</a>
      </nav>
      <a className="headerButton" href={demo}>
        Open a demo
      </a>
    </header>
  );
}

/* One product at a time, with the three beats of the idea pinned on it. */
function Slider({ slides }: { slides: DemoCase[] }) {
  const [index, setIndex] = useState(0);
  const item = slides[index];
  const shot = item && shots[item.key];
  if (!item || !shot) {
    return null;
  }
  const step = (by: number) => setIndex((index + by + slides.length) % slides.length);
  return (
    <div className="slider">
      <div className="tabs" role="tablist" aria-label="Demos">
        {slides.map((slide, at) => (
          <button key={slide.key} type="button" role="tab" aria-selected={at === index} onClick={() => setIndex(at)}>
            {shots[slide.key]?.tab}
          </button>
        ))}
      </div>
      <div className="shot">
        {/* ponytail: only the open slide is loaded, so a new tab shows after its picture arrives; preload the rest if that shows */}
        <img key={item.key} className="shotImage" src={shot.slide} alt={`${item.title}: ${item.line}`} />
        {shot.callouts.map(([left, top], at) => (
          <span key={at} className="callout" style={{ left: `${left / 9.2}%`, top: `${top / 5.75}%` }}>
            <b>{at + 1}</b>
            {calloutLabels[at]}
          </span>
        ))}
        <button type="button" className="slideStep previous" aria-label="Previous demo" onClick={() => step(-1)}>
          <img src={chevron} alt="" />
        </button>
        <button type="button" className="slideStep next" aria-label="Next demo" onClick={() => step(1)}>
          <img src={chevron} alt="" />
        </button>
      </div>
      <div className="caption">
        <div>
          <p className="captionTitle">
            {item.title}
            <span className="tag">{item.kind}</span>
          </p>
          <p className="captionLine">{item.line}</p>
        </div>
        <a className="captionButton" href={item.path}>
          Try this demo live →
        </a>
      </div>
    </div>
  );
}

function Hero({ available, demo }: { available: DemoCase[]; demo: string }) {
  return (
    <section className="hero">
      <div className="heroBackground" aria-hidden="true">
        <div className="backgroundTop">
          <img className="glow" src={glowTop} alt="" />
          <span className="hairlines" />
        </div>
        <div className="backgroundBottom">
          <img className="glow" src={glowBottom} alt="" />
          <span className="dither" />
          <span className="hairlines" />
        </div>
        <span className="fade" />
      </div>
      <Header demo={demo} />
      <div className="heroText">
        <h1>
          A <em>private</em> brain
          <br />
          for your product.
        </h1>
        <p className="heroLede">An AI assistant that works by calling your page’s own functions, inside an enclave nobody can read.</p>
        <ul className="checks">
          {checks.map((check) => (
            <li key={check}>
              <img src={circleCheck} alt="" />
              {check}
            </li>
          ))}
        </ul>
        <a className="pill brandPill" href="#demos">
          See the live demos
        </a>
      </div>
      <Slider slides={available.filter((item) => shots[item.key])} />
    </section>
  );
}

function Heading({ eyebrow, title, lede }: { eyebrow: string; title: string; lede: string }) {
  return (
    <div className="heading">
      <p className="headingEyebrow">{eyebrow}</p>
      <h2>{title}</h2>
      <p className="headingLede">{lede}</p>
    </div>
  );
}

/* The idea as one example, read left to right: you ask, the brain in the enclave decides, the page does it. */
function HowItWorks() {
  return (
    <section className="section" id="how">
      <Heading eyebrow="How it works" title="The page has the last word" lede="The model runs in sealed hardware and can only ask your page to do things. Three parts make that work." />
      <div className="flow" aria-label="You ask, the private brain decides which function to call, and your page runs it">
        <div className="beat">
          <p className="beatLabel">You ask</p>
          <div className="illo">
            <img src={illoYouAsk} alt="" />
            <span className="illoAsk">Show the key levels</span>
          </div>
        </div>
        <img className="flowArrow" src={arrow} alt="" />
        <div className="enclave">
          <p className="enclaveLabel">
            <img src={lock} alt="" />
            Sealed hardware (enclave)
          </p>
          <div className="beat">
            <p className="beatLabel">Private brain</p>
            <div className="illo">
              <img src={illoPrivateBrain} alt="" />
            </div>
          </div>
        </div>
        <img className="flowArrow" src={arrow} alt="" />
        <div className="beat">
          <p className="beatLabel">Your page does it</p>
          <div className="illo">
            <img src={illoPageDoesIt} alt="" />
            <code className="illoCall">drawLevels()</code>
          </div>
        </div>
      </div>
      <ol className="steps">
        {steps.map(([title, text], index) => (
          <li key={title}>
            <span className="stepNumber">0{index + 1}</span>
            <h3>{title}</h3>
            <p>{text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Card({ item }: { item: DemoCase }) {
  const preview = shots[item.key]?.preview;
  return (
    <a className="case" href={item.path}>
      {preview && <img className="casePreview" src={preview} alt="" loading="lazy" />}
      <span className="caseBody">
        <span className="tag">{item.kind}</span>
        <span className="caseTitle">{item.title}</span>
        <span className="caseLine">{item.line}</span>
        <span className="caseOpen">Open demo →</span>
      </span>
    </a>
  );
}

function Footer() {
  return (
    <footer className="siteFooter">
      <div className="footerColumns">
        <div className="footerBrand">
          <img src={footerLogo} alt="Wisp" />
          <p>AI that keeps your secrets. Private by architecture, not by policy.</p>
          <div className="footerSocials">
            {socials.map(([name, href, icon]) => (
              <a key={name} href={href} aria-label={`Wisp on ${name}`}>
                <img src={icon} alt="" />
              </a>
            ))}
          </div>
        </div>
        {footerColumns.map((column) => (
          <div key={column.title} className="footerColumn">
            <h3>{column.title}</h3>
            <ul>
              {column.links.map(([label, href]) => (
                <li key={label}>
                  <a href={href}>{label}</a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="footerCopyright">© 2026 WISP. All rights reserved.</p>
    </footer>
  );
}

function Home({ available }: { available: DemoCase[] }) {
  const demo = available[0]?.path ?? "#demos";
  return (
    <main className="home">
      <Hero available={available} demo={demo} />
      <HowItWorks />
      <section className="section" id="demos">
        <Heading eyebrow="Live demos" title="See it inside five products" lede="Five made-up products, each with Wisp built in. Open one and talk to it." />
        <div className="cases">
          {available.map((item) => (
            <Card key={item.key} item={item} />
          ))}
        </div>
      </section>
      <section className="closing">
        <h2>A private brain for your product</h2>
        <p>One route with an API key. No model keys, no prompts in the bundle, no AI code in your product.</p>
        <a className="pill brandPill" href={demo}>
          Open a demo
        </a>
      </section>
      <Footer />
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
