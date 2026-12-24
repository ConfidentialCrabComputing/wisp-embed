import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { appearancePath, installationPath, installationsPath } from "@usewisp/embed-protocol/installation";
import type { Appearance, Installation } from "@usewisp/embed-protocol/installation";
import type { FormatName } from "@usewisp/embed-protocol/themes";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import { chromium, firefox, webkit } from "playwright";
import type { BrowserContext, BrowserContextOptions, FrameLocator, Page } from "playwright";
import { localTarget } from "./build.js";

const { values } = parseArgs({ options: { shots: { type: "string" }, engine: { type: "string", default: "chromium" } } });
const state = JSON.parse(readFileSync(new URL("../.local/scripted.json", import.meta.url), "utf8")) as { apiKey: string; installations: Record<string, string> };
const camera = "http://localhost:4501/produits/boitier-orion-m2";
const lens = "http://localhost:4501/produits/objectif-lumen-35";
const bike = "http://localhost:4502/bikes/harbour-7";
const thiefPort = 4599;
const waitMs = 8_000;
const engines = { chromium, firefox, webkit };
let failures = 0;

interface WispWindow {
  Wisp: { setContext: (fields: object) => void; sendMessage: (text: string) => void; destroy: () => void };
}

function check(name: string, passed: boolean, detail = ""): void {
  let mark = "ok  ";
  if (!passed) {
    mark = "FAIL";
    failures += 1;
  }
  process.stdout.write(`${mark} ${name} ${detail}\n`);
}

async function shoot(page: Page, name: string): Promise<void> {
  if (values.shots) {
    await page.screenshot({ path: `${values.shots}/${name}.png` });
  }
}

const panelOf = (page: Page): FrameLocator => page.frameLocator("[data-wisp-widget] iframe");
const entry = (page: Page) => panelOf(page).getByRole("textbox");
const launcherOf = (page: Page) => page.locator("[data-wisp-widget] .launcher");

async function openPanel(page: Page, address: string): Promise<void> {
  await page.goto(address);
  await launcherOf(page).click();
  await entry(page).waitFor();
}

async function ask(page: Page, question: string): Promise<string> {
  const answers = panelOf(page).locator(".messages .assistant:not([aria-hidden])");
  const before = Math.max(1, await answers.count());
  await entry(page).fill(question);
  await entry(page).press("Enter");
  await answers.nth(before).waitFor();
  return answers.nth(before).innerText();
}

const api = createServerClient({ serviceURL: localTarget.serviceURL, apiKey: state.apiKey, verification: "off" });
const setActive = (key: string, active: boolean) => api.request({ method: "PUT", path: `${installationPath(state.installations[key] ?? "")}/active`, body: { active } });
const browser = await engines[values.engine as keyof typeof engines].launch();

async function scenario(name: string, options: BrowserContextOptions, run: (context: BrowserContext, page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "fr-FR", ...options });
  context.setDefaultTimeout(waitMs);
  const page = await context.newPage();
  try {
    await run(context, page);
  } catch (error) {
    check(`${name} runs to its end`, false, String(error).split("\n").slice(0, 3).join(" "));
    await shoot(page, `failed-${name}`);
  }
  await context.close();
}

async function conversation(context: BrowserContext, page: Page): Promise<void> {
  const requests: string[] = [];
  const problems: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  page.on("console", (message) => {
    if (message.type() === "error") {
      problems.push(message.text());
    }
  });
  await page.goto(camera);
  await launcherOf(page).waitFor();
  await page.waitForTimeout(400);
  const offSite = requests.filter((url) => !url.startsWith("http://localhost:4501"));
  check("before opening, only the loader is requested", offSite.length === 1 && offSite[0]?.endsWith(`/embed/v1/${state.installations.focale}.js`) === true, offSite.join(" "));
  await shoot(page, "launcher");
  await launcherOf(page).click();
  await panelOf(page).getByText("Délais de retour ?").waitFor();
  await shoot(page, "welcome");
  await page.evaluate(() => (window as unknown as WispWindow).Wisp.setContext({ variant: "Kit" }));
  const first = await ask(page, "Est-ce que ce boîtier filme en 4K ?");
  check("the answer uses the open page, its product data and setContext", ["Boîtier Orion M2", "1890.00", "Kit"].every((part) => first.includes(part)), JSON.stringify(first));
  await shoot(page, "reply");
  await panelOf(page).getByRole("button", { name: "Fermer" }).click();
  await launcherOf(page).click();
  check("closing keeps the conversation", (await panelOf(page).locator(".messages .user").count()) === 1);

  const later = await context.newPage();
  await openPanel(later, lens);
  await panelOf(later).locator(".resume").waitFor();
  check("a new tab shows no transcript until Resume", (await panelOf(later).locator(".messages").count()) === 0);
  await shoot(later, "resume");
  await panelOf(later).locator(".resume").click();
  await panelOf(later).getByText("Est-ce que ce boîtier filme en 4K").waitFor();
  await later.close();

  await page.goto(lens);
  await panelOf(page).getByText("Est-ce que ce boîtier filme en 4K").waitFor();
  const second = await ask(page, "Et celui-ci ?");
  check("the next page replaces the first one", second.includes("Lumen 35") && !second.includes("Kit"), JSON.stringify(second));
  await page.evaluate(() => (window as unknown as WispWindow).Wisp.sendMessage("Une question préparée"));
  await panelOf(page).getByText("Une question préparée").waitFor();
  check("sendMessage fills a draft and sends nothing", (await panelOf(page).locator(".messages .user").count()) === 2);

  const other = await context.newPage();
  await openPanel(other, bike);
  await other.waitForTimeout(500);
  check("the other shop shows no history of the first", (await panelOf(other).locator(".resume").count()) === 0);

  await page.goto(camera);
  await panelOf(page).getByRole("button", { name: "Conversations passées" }).click();
  const rows = panelOf(page).locator(".history li");
  await rows.first().waitFor();
  await shoot(page, "history");
  await rows.first().getByRole("button", { name: /Supprimer/ }).click();
  await rows.first().getByRole("button", { name: "Supprimer" }).click();
  await panelOf(page).getByText("Aucune conversation enregistrée").waitFor();
  check("deleting a conversation removes it", true);
  await page.keyboard.press("Escape");
  await page.locator("[data-wisp-widget] iframe").waitFor({ state: "hidden" });
  check("Escape closes the panel and gives the focus back", await page.evaluate(() => document.activeElement?.hasAttribute("data-wisp-widget") === true));
  await page.evaluate(() => (window as unknown as WispWindow).Wisp.destroy());
  check("destroy removes everything", await page.evaluate(() => !("Wisp" in window) && document.querySelector("[data-wisp-widget]") === null));
  check("no CSP or script error", problems.length === 0, problems.join(" | "));
}

async function copiedSnippet(_context: BrowserContext, page: Page): Promise<void> {
  const thief = createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>Thief</title><body><script defer src="${localTarget.panelBase}/embed/v1/widget.js" data-installation-id="${state.installations.focale}"></script>`));
  await new Promise<void>((resolve) => thief.listen(thiefPort, "localhost", () => resolve()));
  await page.goto(`http://localhost:${thiefPort}`);
  await launcherOf(page).click();
  await page.getByRole("button", { name: "Réessayer" }).waitFor();
  check("a site that copies the snippet cannot open the panel", true);
  await shoot(page, "refusedSite");
  thief.close();
}

async function phone(_context: BrowserContext, page: Page): Promise<void> {
  await openPanel(page, camera);
  await ask(page, "Quel est le poids du boîtier ?");
  const box = await page.locator("[data-wisp-widget] iframe").boundingBox();
  check("at 320 pixels the panel is a full-width sheet with its composer on screen", box?.width === 320 && Math.round(box.y + box.height) === 568, JSON.stringify(box));
  await page.locator("[data-wisp-widget] .backdrop").click({ position: { x: 160, y: 8 } });
  await page.locator("[data-wisp-widget] iframe").waitFor({ state: "hidden" });
  check("a tap on the page behind closes the sheet", true);
  await shoot(page, "phoneDark");
}

async function selfTest(_context: BrowserContext, page: Page): Promise<void> {
  await page.goto(`${camera}#wisp-check`);
  await page.locator(".check li").getByText("Passed").nth(2).waitFor();
  check("the self-test passes on the page", true);
  await shoot(page, "selfTest");
}

async function inline(_context: BrowserContext, page: Page): Promise<void> {
  await page.goto(`${bike}/inline`);
  await page.locator("#inline-assistant .block .field").click();
  await entry(page).waitFor();
  const inside = await page.locator("#inline-assistant iframe").count();
  await page.locator("#inline-assistant").scrollIntoViewIfNeeded();
  check("inline placement opens inside the page", inside === 1);
  await shoot(page, "inline");
}

async function stopped(_context: BrowserContext, page: Page): Promise<void> {
  await openPanel(page, camera);
  await entry(page).fill("Une réponse très longue");
  await entry(page).press("Enter");
  await panelOf(page).getByText("A long scripted sentence").first().waitFor();
  await panelOf(page).getByRole("button", { name: "Arrêter" }).click();
  await panelOf(page).getByText("Réponse arrêtée").waitFor();
  check("Stop ends the answer and keeps what was written", (await panelOf(page).locator(".messages .assistant").last().innerText()).includes("A long scripted sentence"));
}

async function blockedStorage(context: BrowserContext, page: Page): Promise<void> {
  await context.addInitScript({ content: 'Object.defineProperty(window, "indexedDB", { value: undefined });' });
  await openPanel(page, camera);
  await panelOf(page).getByText("empêche l’assistant d’enregistrer sa clé").waitFor();
  check("without storage, the panel warns and still answers", (await ask(page, "Et sans stockage ?")).includes("Scripted reply"));
  await shoot(page, "storage");
}

async function offline(context: BrowserContext, page: Page): Promise<void> {
  await openPanel(page, camera);
  await ask(page, "Première question");
  await context.setOffline(true);
  await entry(page).fill("Sans réseau");
  await entry(page).press("Enter");
  await panelOf(page).getByRole("alert").first().waitFor({ timeout: 30_000 });
  check("offline, the panel says so and keeps the draft", (await entry(page).inputValue()) === "Sans réseau");
  await context.setOffline(false);
}

async function tags(_context: BrowserContext, page: Page): Promise<void> {
  const warnings: string[] = [];
  page.on("console", (message) => warnings.push(message.text()));
  await page.goto(camera);
  await launcherOf(page).waitFor();
  const insert = (installationID: string) =>
    page.evaluate(
      ([source, value]) =>
        new Promise((resolve) => {
          const script = document.createElement("script");
          script.src = source ?? "";
          script.dataset.installationId = value;
          script.onload = resolve;
          document.body.append(script);
        }),
      [`${localTarget.panelBase}/embed/v1/widget.js`, installationID],
    );
  const count = () => page.locator("[data-wisp-widget]").count();
  await insert(state.installations.focale ?? "");
  const repeated = await count();
  await insert(state.installations.nordvik ?? "");
  check("a repeated tag is harmless and a second installation is refused", repeated === 1 && (await count()) === 1 && warnings.some((text) => text.includes("already in use")));
  await page.evaluate(() => (window as unknown as WispWindow).Wisp.destroy());
  await insert(state.installations.focale ?? "");
  check("a tag inserted after destroy starts again", (await count()) === 1);
  await page.evaluate(() => {
    (window as unknown as WispWindow).Wisp.destroy();
    (window as unknown as { Wisp: string }).Wisp = "of the site";
  });
  await insert(state.installations.focale ?? "");
  check("a window.Wisp of the site is left alone", (await count()) === 0 && (await page.evaluate(() => (window as unknown as { Wisp: unknown }).Wisp)) === "of the site");
}

const closedParts: Record<FormatName, string> = { bubble: ".launcher", teaser: ".teaser-text", bar: ".bar .field", side: ".tab", block: ".block .field", search: ".search-button" };
const difficult = "http://localhost:4501/difficile";
const widget = (page: Page, part: string) => page.locator(`[data-wisp-widget] ${part}`);

function inside(box: { x: number; y: number; width: number; height: number } | null, page: Page): boolean {
  const size = page.viewportSize();
  return box !== null && size !== null && box.x >= -1 && box.y >= -1 && box.x + box.width <= size.width + 1 && box.y + box.height <= size.height + 1;
}

function tryFormat(format: FormatName, address: string, name: string) {
  return async (_context: BrowserContext, page: Page): Promise<void> => {
    await page.goto(`${address}#wisp-format=${format}`);
    const part = widget(page, closedParts[format]);
    await part.waitFor();
    await part.scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
    await shoot(page, `format-${name}-${format}-closed`);
    await part.click();
    await entry(page).waitFor();
    await page.waitForTimeout(450);
    await page.keyboard.type("Combien ?");
    await page.keyboard.press("Enter");
    const answer = panelOf(page).locator(".messages .assistant:not([aria-hidden])").nth(1);
    await answer.waitFor();
    await page.waitForTimeout(700);
    const fits = inside(await widget(page, ".frame").boundingBox(), page);
    const text = await answer.innerText();
    await shoot(page, `format-${name}-${format}-open`);
    await page.keyboard.press("Escape");
    await widget(page, ".frame").waitFor({ state: "hidden" });
    let back = closedParts[format];
    if (format === "teaser") {
      back = ".launcher";
    }
    await widget(page, back).waitFor();
    check(`${name}: ${format} opens on a click, takes the keys at once, answers from the page and closes`, fits && text.includes("Page: "), `fits=${fits}`);
  };
}

async function chips(_context: BrowserContext, page: Page): Promise<void> {
  await page.goto(`${camera}#wisp-format=bar`);
  await widget(page, ".bar .chip").first().click();
  await panelOf(page).locator(".messages .user").getByText("Quels objectifs vont").waitFor();
  await panelOf(page).locator(".messages .assistant:not([aria-hidden])").nth(1).waitFor();
  check("a suggested question of the closed bar is asked at once", true);
}

async function teaserStaysAway(_context: BrowserContext, page: Page): Promise<void> {
  await page.goto(`${camera}#wisp-format=teaser`);
  await widget(page, ".teaser-close").click();
  await page.goto(`${lens}#wisp-format=teaser`);
  await widget(page, ".launcher").waitFor();
  check("a dismissed message does not come back during the visit", (await widget(page, ".teaser").count()) === 0);
}

async function banner(_context: BrowserContext, page: Page): Promise<void> {
  for (const format of ["bubble", "bar", "search"] as const) {
    await page.goto("about:blank");
    await page.goto(`${difficult}#wisp-format=${format}`);
    const part = widget(page, closedParts[format]);
    await part.waitFor();
    await page.waitForTimeout(900);
    const cookies = await page.locator(".cookies").boundingBox();
    const above = await part.boundingBox();
    const clears = above !== null && cookies !== null && above.y + above.height <= cookies.y;
    await page.locator("[data-accept]").click();
    await page.waitForTimeout(900);
    const after = await part.boundingBox();
    check(`${format} rises above a cookie banner, then comes back down`, clears && after !== null && above !== null && after.y > above.y + 40);
  }
}

async function changingSite(_context: BrowserContext, page: Page): Promise<void> {
  await page.goto(`${difficult}#wisp-format=block`);
  await widget(page, ".block").waitFor();
  const first = await page.locator("main [data-wisp-widget]").count();
  await page.locator("[data-next]").click();
  await page.locator("main:has-text('Contenu suivant') [data-wisp-widget]").waitFor();
  await widget(page, ".block .field").click();
  await panelOf(page).getByRole("textbox").waitFor();
  const text = await ask(page, "Quel prix ?");
  check("the block follows a page replaced without a load, and reads the new content", first === 1 && text.includes("Contenu suivant"), JSON.stringify(text));
  await page.evaluate(() => document.querySelector("main")?.replaceWith(document.createElement("section")));
  await asked(page, "Quel prix ?").waitFor();
  check("an open conversation survives a page replaced without a load", await widget(page, ".frame").isVisible());
  await panelOf(page).getByRole("button", { name: "Fermer" }).click();
  await widget(page, ".frame").waitFor({ state: "hidden" });
  await page.goto("about:blank");
  await page.goto(`${difficult}#wisp-format=block`);
  await widget(page, ".block").waitFor();
  await page.locator("[data-empty]").click();
  await widget(page, ".launcher").waitFor();
  check("without a place for the block, the bubble takes over", (await widget(page, ".block").count()) === 0);
}

const asked = (page: Page, question: string) => panelOf(page).locator(".messages .user").getByText(question);

function followsPages(format: FormatName) {
  return async (_context: BrowserContext, page: Page): Promise<void> => {
    await page.goto(`${camera}#wisp-format=${format}`);
    await widget(page, closedParts[format]).click();
    await ask(page, "Une question à garder");
    await page.goto(`${lens}#wisp-format=${format}`);
    if (format === "search") {
      await widget(page, closedParts.search).click();
    }
    await asked(page, "Une question à garder").waitFor();
    await page.waitForTimeout(700);
    const site = await page.evaluate(() => ({ scroll: window.scrollY, focused: document.activeElement?.hasAttribute("data-wisp-widget") === true }));
    const text = await ask(page, "Et ici ?");
    check(`${format}: the conversation goes on from page to page, without moving the site`, text.includes("Lumen 35") && (format === "search" || (site.scroll === 0 && !site.focused)), JSON.stringify(site));
    await page.keyboard.press("Escape");
    await widget(page, ".frame").waitFor({ state: "hidden" });
    await page.goto(`${camera}#wisp-format=${format}`);
    await page.waitForTimeout(700);
    check(`${format}: a closed panel stays closed on the next page`, await widget(page, ".frame").isHidden());
  };
}

async function leavesMidReply(_context: BrowserContext, page: Page): Promise<void> {
  await openPanel(page, camera);
  await panelOf(page).locator(".page").click();
  await entry(page).fill("une réponse très longue, puis je change");
  await entry(page).press("Enter");
  await asked(page, "une réponse très longue, puis je change").waitFor();
  await page.waitForTimeout(900);
  await page.goto(lens);
  await asked(page, "une réponse très longue, puis je change").waitFor();
  check("reading the page stays off on the next page", (await panelOf(page).locator(".page").getAttribute("aria-pressed")) === "false");
  await panelOf(page).getByRole("button", { name: "Nouvelle conversation" }).click();
  await page.goto(camera);
  await entry(page).waitFor();
  await page.waitForTimeout(700);
  check("a page change during a reply keeps the question, and a new conversation is not undone", (await panelOf(page).locator(".messages .user").count()) === 0);
}

async function followsPhone(_context: BrowserContext, page: Page): Promise<void> {
  await openPanel(page, camera);
  await ask(page, "Une question du téléphone");
  await page.goto(lens);
  await launcherOf(page).waitFor();
  await page.waitForTimeout(700);
  const covered = await widget(page, ".frame").isVisible();
  await launcherOf(page).click();
  await asked(page, "Une question du téléphone").waitFor();
  check("on a phone, the next page is not covered and the conversation is one tap away", !covered);
}

async function ownTriggers(_context: BrowserContext, page: Page): Promise<void> {
  await page.goto(`${difficult}#wisp-format=search`);
  await widget(page, ".search-button").waitFor();
  await page.locator("input[name=field]").fill("a");
  await page.locator("input[name=field]").press("/");
  const typed = await page.locator("input[name=field]").inputValue();
  const quiet = await widget(page, ".frame").isHidden();
  await page.locator("h1").first().click();
  await page.keyboard.press("/");
  await entry(page).waitFor();
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await widget(page, ".frame").waitFor({ state: "hidden" });
  await page.locator("[data-wisp-open]").click();
  await widget(page, ".frame").waitFor();
  check("the / key opens the search but not while typing, and a button of the site opens it too", typed === "a/" && quiet);
}

async function pinned(_context: BrowserContext, page: Page): Promise<void> {
  const release = (await (await fetch(`${localTarget.panelBase}/embed/v1/release.json`)).json()) as { release: string; integrity: string };
  await page.goto(camera);
  await launcherOf(page).waitFor();
  const insert = (integrity: string) =>
    page.evaluate(
      ([source, hash, installationID]) =>
        new Promise((resolve) => {
          const script = document.createElement("script");
          Object.assign(script, { src: source, integrity: hash, crossOrigin: "anonymous" });
          script.addEventListener("load", () => resolve(true));
          script.addEventListener("error", () => resolve(false));
          script.dataset.installationId = installationID;
          script.dataset.launcher = '{"format":"bar","placeholder":"Pinned field"}';
          document.body.append(script);
        }),
      [`${localTarget.panelBase}/embed/${release.release}/widget.js`, integrity, state.installations.focale ?? ""],
    );
  await page.evaluate(() => (window as unknown as WispWindow).Wisp.destroy());
  const altered = await insert(release.integrity.replace(/.{4}$/, "AAA="));
  const exact = await insert(release.integrity);
  await widget(page, ".bar").getByText("Pinned field").click();
  await entry(page).waitFor();
  check("a pinned script needs its exact hash and carries its own look", altered === false && exact === true);
}

async function typingOnPhone(_context: BrowserContext, page: Page): Promise<void> {
  await page.goto(`${difficult}#wisp-format=bar`);
  await widget(page, ".bar").waitFor();
  await page.locator("input[name=field]").focus();
  const hidden = await widget(page, ".bar").isHidden();
  await page.locator("input[name=field]").blur();
  check("on a phone, the bar leaves while a field of the site is used", hidden && (await widget(page, ".bar").isVisible()));
}

/* The second shop, and what publishes a change of its appearance. */
async function secondShop() {
  const read = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const answer = await api.request({ method, path, body });
    if (!(answer instanceof Response) || !answer.ok) {
      throw new Error(`${method} ${path} failed`);
    }
    return (await answer.json()) as T;
  };
  const { installations } = await read<{ installations: Installation[] }>("GET", installationsPath);
  const site = installations.find((entry) => entry.installationID === state.installations.nordvik);
  if (!site) {
    throw new Error("The second shop is not installed");
  }
  const path = appearancePath(site.assistantID);
  const publish = async (changes: object) => {
    const stored = await read<Appearance>("GET", path);
    const drafted = await read<Appearance>("PUT", path, { ifUpdatedAt: stored.updatedAt, draft: { ...stored.draft, ...changes } });
    await read("POST", `${path}/publish`, { ifUpdatedAt: drafted.updatedAt });
  };
  return { site, publish };
}

async function published(context: BrowserContext, page: Page): Promise<void> {
  const { site, publish } = await secondShop();
  const own = `${site.panelOrigin}/${site.installationID}/chat`;
  const refused = (await page.goto(own))?.status();
  await publish({ format: "side", ownPage: true });
  try {
    await page.goto(bike);
    await widget(page, ".tab").waitFor();
    check("a format published in the Console reaches the site with the same script", true);
    await page.goto(own);
    await page.getByRole("textbox").fill("Which size?");
    await page.getByRole("textbox").press("Enter");
    await page.locator(".messages .assistant:not([aria-hidden])").nth(1).waitFor();
    await shoot(page, "ownPage");
    const headers = (await page.request.get(own)).headers();
    check("its own page answers, only once it is turned on, and cannot be framed", refused === 404 && headers["content-security-policy"]?.includes("frame-ancestors 'none'") === true);
  } finally {
    await publish({ format: "bubble", ownPage: false });
  }
  await setActive("nordvik", false);
  try {
    const other = await context.newPage();
    await other.goto(bike);
    await other.waitForTimeout(600);
    check("a disabled installation shows nothing on the next page load", (await other.locator("[data-wisp-widget]").count()) === 0);
  } finally {
    await setActive("nordvik", true);
  }
}

async function disabledSite(context: BrowserContext, page: Page): Promise<void> {
  const other = await context.newPage();
  await openPanel(page, bike);
  await openPanel(other, camera);
  await ask(page, "Which size fits me?");
  await setActive("nordvik", false);
  try {
    await entry(page).fill("Still there?");
    await entry(page).press("Enter");
    await panelOf(page).getByText("not available for now").waitFor();
    check("a disabled installation stops an open panel, and the draft stays", (await entry(page).inputValue()) === "Still there?");
    await shoot(page, "disabled");
    await setActive("nordvik", true);
    await panelOf(page).getByRole("button", { name: "Try again" }).click();
    check("enabled again, the open panel answers without a reload", (await ask(page, "Still there now?")).includes("Scripted reply"));
    check("the other shop keeps answering", (await ask(other, "Et la livraison ?")).includes("Scripted reply"));
  } finally {
    await setActive("nordvik", true);
  }
}

await (await secondShop()).publish({ format: "bubble", ownPage: false });
await Promise.all([
  scenario("conversation", {}, conversation),
  scenario("copiedSnippet", {}, copiedSnippet),
  scenario("phone", { viewport: { width: 320, height: 568 }, colorScheme: "dark" }, phone),
  scenario("selfTest", {}, selfTest),
  scenario("inline", {}, inline),
  scenario("stopped", {}, stopped),
  scenario("blockedStorage", {}, blockedStorage),
  scenario("offline", {}, offline),
  scenario("tags", {}, tags),
  scenario("chips", {}, chips),
  scenario("teaserStaysAway", {}, teaserStaysAway),
  scenario("banner", {}, banner),
  scenario("changingSite", {}, changingSite),
  scenario("ownTriggers", {}, ownTriggers),
  scenario("leavesMidReply", {}, leavesMidReply),
  scenario("followsPhone", { viewport: { width: 390, height: 844 } }, followsPhone),
  scenario("pinned", {}, pinned),
  scenario("typingOnPhone", { viewport: { width: 390, height: 844 } }, typingOnPhone),
]);
const names = Object.keys(closedParts) as FormatName[];
await Promise.all(names.map((format) => scenario(`follows-${format}`, {}, followsPages(format))));
await Promise.all([
  ...names.map((format) => scenario(`computer-${format}`, {}, tryFormat(format, camera, "computer"))),
  ...names.map((format) => scenario(`phone-${format}`, { viewport: { width: 390, height: 844 } }, tryFormat(format, lens, "phone"))),
  ...names.map((format) => scenario(`difficult-${format}`, {}, tryFormat(format, difficult, "difficult"))),
]);
await scenario("disabledSite", {}, disabledSite);
await scenario("published", { locale: "en-GB" }, published);
api.close();
await browser.close();
process.exitCode = Math.min(failures, 1);
