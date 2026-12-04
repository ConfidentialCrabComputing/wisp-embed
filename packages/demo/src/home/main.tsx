import { useEffect, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { cases } from "../cases.js";
import type { DemoCase } from "../cases.js";
import { loadConfig } from "../demoConfig.js";
import { homeURL } from "../site.js";
import askArrow from "./assets/ask-arrow.svg";
import askGlow from "./assets/ask-glow.webp";
import chevron from "./assets/chevron-prev.svg";
import circleCheck from "./assets/circle-check.svg";
import compareStrike from "./assets/compare-strike.svg";
import ctaStrike from "./assets/cta-strike.svg";
import footerLogo from "./assets/footer-logo.svg";
import githubIcon from "./assets/github.svg";
import glowBottom from "./assets/glow-bottom.webp";
import glowTop from "./assets/glow-top.webp";
import itemNo from "./assets/item-no.svg";
import itemYes from "./assets/item-yes.svg";
import linkedin from "./assets/linkedin.svg";
import lock from "./assets/lock.svg";
import mascot from "./assets/mascot.svg";
import mascotTail from "./assets/mascot-tail.svg";
import no from "./assets/no.svg";
import pillLock from "./assets/pill-lock.svg";
import plus from "./assets/plus.svg";
import stepAi from "./assets/step-ai.svg";
import stepApi from "./assets/step-api.svg";
import stepArrow from "./assets/step-arrow.svg";
import stepKernel from "./assets/step-kernel.svg";
import stepProduct from "./assets/step-product.svg";
import wispLogo from "./assets/wisp-logo.svg";
import x from "./assets/x.svg";
import yes from "./assets/yes.svg";
import { calloutLabels, shots } from "./shots.js";
import "../wisp.css";
import "./home.css";

const docs = "https://docs.embed.usewisp.io";
const github = "https://github.com/ConfidentialCrabComputing/wisp-embed";
const calendly = "https://calendly.com/d/d39j-fjz-jsh/wisp";

const checks = ["Nobody can read the chat", "Runs your page’s own functions", "No AI code in your product"];

/* What a user could just ask, each with the case that answers it. */
const asks = [
  ["tallyfox", "Which invoices are overdue?"],
  ["exchange", "Where are the key levels on this chart?"],
  ["clinic", "Explain my lab results in plain English"],
  ["tallyfox", "Send Northwind Studio a reminder"],
  ["hr", "How much time off do I have left?"],
  ["robot", "Grab the key and open the door"],
];

const fetched = [
  ["Avg. weekly revenue", "$18,420"],
  ["Payroll, last 4 weeks", "$9,640"],
  ["Next payout", "$6,912 · Thu"],
];

const inYourProduct = ["The Wisp SDK on your page", "One backend route that mints tokens"];
const notInYourProduct = ["Model API keys", "Prompts in the bundle", "AI code to maintain"];

const journey = [
  { title: "Your product", text: "The customer asks in your UI. The session is signed to that one customer.", icon: stepProduct },
  { title: "Wisp agent + Kernel", text: "Opens that customer’s memory. Checks every tool call against their scope.", icon: stepKernel },
  { title: "AI", text: "Open-weight model in sealed memory. Nobody can see inside.", icon: stepAi },
  { title: "Your API", text: "Receives only the calls the Kernel allowed, for that customer.", icon: stepApi },
];

/* What Wisp does and a typical support chatbot does not; `policy` is where the chatbot only promises it. */
const comparison = [
  { lead: "Private memory", rest: " per customer" },
  { lead: "Your team can’t read", rest: " conversations" },
  { lead: "Model provider can’t read", rest: " prompts" },
  { lead: "Never used", rest: " to train models", policy: true },
  { lead: "Hardware proof", rest: " of privacy" },
];

const faq = [
  [
    "What is Wisp Embedded, and who is it for?",
    "A private AI agent you embed in your own product. Each of your customers gets their own agent that knows their account, remembers their history and takes actions with their approval.",
    "It’s built for platforms that hold data customers think twice about sharing: payments and fintech, HR and payroll, health and wellness, legal, tax and advisory.",
  ],
  [
    "How much engineering work does it take?",
    "Most of the work is deciding what the agent may do. You add one component to your front end, mint a session token per customer on your server, and expose the actions you already have over MCP. We scope your integration together on the demo call.",
  ],
  [
    "How is this different from a support chatbot?",
    "Support chatbots answer from your help center and keep every conversation for your team to review. A Wisp agent acts on each customer’s own account, remembers them across sessions, and runs in sealed hardware, so nobody can read what they said.",
  ],
  [
    "Can we read our customers’ conversations?",
    "No. Conversations and memory are only ever opened inside the enclave, for the customer they belong to. Nobody on your team, at Wisp or at the model provider can read them.",
    "You still see what you need to run it: usage, cost, and which actions ran, were approved, blocked or failed.",
  ],
  [
    "What can the agent see and do in our platform?",
    "Only what you expose. You connect your existing API as MCP tools and mark each one allow, ask or deny. The Kernel stamps the customer’s scope onto every call, so the model can’t widen it, and anything that writes waits for the customer’s approval.",
  ],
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
  ["GitHub", github, githubIcon],
];

/*
 * Books a demo as usewisp.io/booking does: Calendly's popup over the page.
 * A real link underneath: when an ad blocker holds Calendly's script back, the click opens Calendly in a new tab.
 */
function BookDemo({ children }: { children: string }) {
  const openPopup = (event: MouseEvent) => {
    const { Calendly } = window as Window & { Calendly?: { initPopupWidget(options: { url: string }): void } };
    if (!Calendly) {
      return;
    }
    event.preventDefault();
    // The event's title and description push the calendar past the popup's height.
    Calendly.initPopupWidget({ url: `${calendly}?hide_gdpr_banner=1&hide_event_type_details=1` });
  };
  return (
    <a className="pill brandPill" href={calendly} target="_blank" rel="noopener" onClick={openPopup}>
      {children}
    </a>
  );
}

function Header({ demo }: { demo: string }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    // One bar height: the bar has its background before the page's text slides under it.
    const onScroll = () => setScrolled(window.scrollY > 64);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <header className="siteHeader" data-scrolled={scrolled || undefined}>
      <a className="brand" href={homeURL} aria-label="Wisp Embed">
        <img src={wispLogo} alt="" />
        <span>Embed</span>
      </a>
      <nav>
        <a href="#how">How it works</a>
        <a href="#demos">Demos</a>
        <a href={docs}>Docs</a>
        <a className="navGithub" href={github}>
          <img src={githubIcon} alt="" />
          GitHub
        </a>
      </nav>
      <a className="headerButton" href={demo}>
        Open a demo
      </a>
    </header>
  );
}

/* One product at a time, with the three beats of the idea pinned on it. */
function Slider({ slides }: { slides: DemoCase[] }) {
  const [chosen, setIndex] = useState(0);
  // The slides can get fewer once the backend has answered.
  const index = Math.min(chosen, slides.length - 1);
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
        <img key={item.key} className="shotImage" src={shot.slide} alt={`${item.title}: ${item.line}`} fetchPriority="high" />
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
          <em>Private</em> AI expert
          <br />
          inside your product
        </h1>
        <p className="heroLede">Wisp knows your users, calls your own functions and keeps your platform’s data confidential</p>
        <ul className="checks">
          {checks.map((check) => (
            <li key={check}>
              <img src={circleCheck} alt="" />
              {check}
            </li>
          ))}
        </ul>
        <BookDemo>Get started</BookDemo>
      </div>
      <Slider slides={available.filter((item) => shots[item.key])} />
    </section>
  );
}

function Heading({ eyebrow, title, lede }: { eyebrow?: string; title: string; lede?: string }) {
  return (
    <div className="heading">
      {eyebrow && <p className="headingEyebrow">{eyebrow}</p>}
      <h2>{title}</h2>
      {lede && <p className="headingLede">{lede}</p>}
    </div>
  );
}

function Ask({ available }: { available: DemoCase[] }) {
  const cards = asks.flatMap(([key, quote]) => available.filter((item) => item.key === key).map((item) => ({ item, quote })));
  if (!cards.length) {
    return null;
  }
  return (
    <section className="section ask">
      <img className="askGlow" src={askGlow} alt="" />
      <Heading title="What if your users could just ask:" />
      <div className="asks">
        {cards.map(({ item, quote }) => (
          <a key={quote} className="askCard" href={item.path}>
            <span className="askAvatar">{item.title.replace("The ", "").charAt(0).toUpperCase()}</span>
            <span className="askCopy">
              <span className="askQuote">“{quote}”</span>
              <span className="tag">{item.title}</span>
            </span>
            <img src={askArrow} alt="" />
          </a>
        ))}
      </div>
    </section>
  );
}

function Feature({ title, lede, flipped, children }: { title: string; lede: string; flipped?: boolean; children: ReactNode }) {
  return (
    <div className="feature" data-flipped={flipped}>
      <div className="featureCopy">
        <h2>{title}</h2>
        <p>{lede}</p>
      </div>
      {children}
    </div>
  );
}

function PrivatePill() {
  return (
    <span className="privatePill">
      <img src={pillLock} alt="" />
      Private
    </span>
  );
}

/* The two chats are pictures of a product, not controls: a screen reader skips them. */
function Features() {
  return (
    <section className="section features">
      <Feature title="Your app’s (confidential) brain" lede="Your AI runs inside sealed hardware nobody can access. Your user chats are invisible to us, you and the AI provider.">
        <div className="mock" aria-hidden="true">
          <div className="mockHeader">
            <img src={wispLogo} alt="" />
            <PrivatePill />
          </div>
          <p className="mockBubble">Can I afford a part-time hire before the holidays?</p>
          <div className="mockBox fetched">
            <p className="fetchedHeader">
              <code>account.summary</code>
              <span>fetched from your API</span>
            </p>
            {fetched.map(([label, value]) => (
              <p key={label} className="fetchedRow">
                <span>{label}</span>
                <b>{value}</b>
              </p>
            ))}
            <p className="fetchedNote">
              <b>From memory:</b> wants to open a third location by spring
            </p>
            <p className="fetchedNote muted">Not fetched: customer list, card data and 39 other fields</p>
          </div>
          <div className="mockAnswer">
            <p>
              <b>Yes, up to about 20 hours a week.</b> On $18,420 a week, payroll would go from 13% to about 15% of revenue.
            </p>
            <p>That still leaves room for the third location you’re saving toward.</p>
          </div>
        </div>
      </Feature>
      <Feature flipped title="Runs your own tools and functions" lede="Whitelist any commands you want the Wisp agent to execute on your platform. Block anything you don’t.">
        <div className="mock" aria-hidden="true">
          <div className="mockHeader">
            <b>Tallyfox Assistant</b>
            <PrivatePill />
          </div>
          <p className="mockBubble">Which invoices are overdue?</p>
          <p className="mockCall">
            <code>listInvoices()</code>
            ran on your page
          </p>
          <div className="mockAnswer">
            <p>
              <b>3 invoices are overdue</b>, €17,560 in total. Northwind Studio is the oldest at 24 days.
            </p>
          </div>
          <div className="mockBox approval">
            <p>
              <b>Send Northwind Studio a reminder?</b>
              <span>Needs your OK · runs sendReminder()</span>
            </p>
            <span className="approve">Approve</span>
            <span className="notNow">Not now</span>
          </div>
        </div>
      </Feature>
      <Feature title="No AI code in your product" lede="All Wisp needs on your end is one route with an API key. Your backend only mints tokens - no model keys to store, rotate or leak.">
        <div className="mock inventory">
          <h3>In your product</h3>
          <ul>
            {inYourProduct.map((item) => (
              <li key={item}>
                <img src={itemYes} alt="" />
                {item}
              </li>
            ))}
          </ul>
          <h3>Not in your product</h3>
          <ul className="absent">
            {notInYourProduct.map((item) => (
              <li key={item}>
                <img src={itemNo} alt="" />
                {item}
              </li>
            ))}
          </ul>
        </div>
      </Feature>
    </section>
  );
}

/* A message's way from the customer to the model and back, the two sealed steps inside one frame. */
function PrivateByDesign() {
  const [product, kernel, ai, api] = journey.map((step, at) => (
    <li key={step.title} className="step">
      <p className="stepTop">
        0{at + 1}
        <span>
          <img src={step.icon} alt="" />
        </span>
      </p>
      <div>
        <h4>{step.title}</h4>
        <p>{step.text}</p>
      </div>
    </li>
  ));
  const arrow = (
    <li className="journeyArrow" aria-hidden="true">
      <img src={stepArrow} alt="" />
    </li>
  );
  return (
    <section className="section private" id="how">
      <Heading title="Private by design" lede="Wisp processes every message in sealed hardware that nobody (including us) can look into - with proof for each session." />
      <div className="journeyHeading">
        <h3>What happens to a message</h3>
        <p>From your customer’s keyboard to the model and back.</p>
      </div>
      <ol className="journey">
        {product}
        {arrow}
        <li className="sealed">
          <p className="sealedLabel">
            <img src={lock} alt="" />
            Sealed hardware (TEE)
          </p>
          <ol>
            {kernel}
            {arrow}
            {ai}
          </ol>
        </li>
        {arrow}
        {api}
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

/* The title corrects itself on screen ("safest" struck out, "only" written over it); read aloud, it is the corrected line. */
function Compare() {
  return (
    <section className="section compare">
      <h2 aria-label="The only way to put AI inside your product">
        <span aria-hidden="true">
          The safest way to put AI inside your product
          <span className="compareOnly">only</span>
          <img className="compareStrike" src={compareStrike} alt="" />
        </span>
      </h2>
      <div className="compareBody">
        <img className="mascot" src={mascot} alt="" />
        <div className="compareCard">
          <table>
            <thead>
              <tr>
                <td />
                <th scope="col">
                  <img src={wispLogo} alt="Wisp" width={72} />
                  <small>Embedded</small>
                </th>
                <th scope="col">
                  Support chatbots
                  <small>typical in-app AI</small>
                </th>
              </tr>
            </thead>
            <tbody>
              {comparison.map((row) => (
                <tr key={row.lead}>
                  <th scope="row">
                    <b>{row.lead}</b>
                    {row.rest}
                  </th>
                  <td>
                    <img src={yes} alt="Yes" />
                  </td>
                  <td>
                    {row.policy && <span className="policy">policy</span>}
                    {!row.policy && (
                      <span className="no">
                        <img src={no} alt="No" />
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <img className="mascotTail" src={mascotTail} alt="" />
      </div>
      <div className="compareAction">
        <BookDemo>Book a demo</BookDemo>
        <p>
          30-minute walkthrough <span>·</span> No commitment
        </p>
      </div>
    </section>
  );
}

function Faq() {
  return (
    <section className="section faq" id="faq">
      <h2>What teams ask before they embed Wisp</h2>
      <div className="faqList">
        {faq.map(([question, ...answer]) => (
          <details key={question}>
            <summary>
              {question}
              <img src={plus} alt="" />
            </summary>
            {answer.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </details>
        ))}
      </div>
    </section>
  );
}

/* The main site's sign-off, "can’t" written over a struck-out "won’t", with the demo call as its action as on usewisp.io/booking. */
function Closing() {
  return (
    <section className="closing">
      <h2 aria-label="AI that can’t leak your secrets">
        <span className="stack" aria-hidden="true">
          <span className="written">
            ca<span className="tight">n</span>’t
          </span>
          <span className="struck">AI that won’t leak your secrets</span>
          <span className="strike">
            <img src={ctaStrike} alt="" />
          </span>
        </span>
      </h2>
      <p>Ask the things you’d never type anywhere else. Wisp keeps them between you and your phone.</p>
      <BookDemo>Book a demo</BookDemo>
    </section>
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
      <Ask available={available} />
      <Features />
      <PrivateByDesign />
      <section className="section" id="demos">
        <Heading eyebrow="Live demos" title="See it inside five products" lede="Five made-up products, each with Wisp built in. Open one and talk to it." />
        <div className="cases">
          {available.map((item) => (
            <Card key={item.key} item={item} />
          ))}
        </div>
      </section>
      <Compare />
      <Faq />
      <Closing />
      <Footer />
    </main>
  );
}

// Only the cases whose Assistant the backend knows are shown. The page does not wait for the backend: it shows every case, then drops the ones the backend does not know.
async function start(): Promise<void> {
  const element = document.getElementById("root");
  if (!element) {
    throw new Error("The page has no #root");
  }
  const root = createRoot(element);
  root.render(<Home available={cases} />);
  const config = await loadConfig();
  const known = cases.filter((item) => config.assistants[item.key]);
  if (known.length < cases.length) {
    root.render(<Home available={known} />);
  }
}

void start();

// The slides behind the other tabs are fetched once the page has loaded, so a tab shows its picture at once.
addEventListener("load", () => {
  for (const shot of Object.values(shots)) {
    if (shot) {
      new Image().src = shot.slide;
    }
  }
});
