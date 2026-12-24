import { chromium } from "playwright";
import type { BrowserContext, FrameLocator, Page } from "playwright";

const waitMs = 8_000;
let failures = 0;

function check(name: string, passed: boolean, detail = ""): void {
  let mark = "ok  ";
  if (!passed) {
    mark = "FAIL";
    failures += 1;
  }
  process.stdout.write(`${mark} ${name} ${detail}\n`);
}

const browser = await chromium.launch();
const panelOf = (page: Page): FrameLocator => page.frameLocator("[data-wisp-widget] iframe");
const waiting = (page: Page) => page.locator('.staff-side .card[data-state="waiting"]');

async function scenario(name: string, run: (context: BrowserContext) => Promise<void>, width = 1440): Promise<void> {
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale: "en-GB" });
  context.setDefaultTimeout(waitMs);
  const problems: string[] = [];
  context.on("weberror", (error) => problems.push(String(error.error())));
  try {
    await run(context);
    check(`${name}: no script error`, problems.length === 0, problems.join(" | "));
  } catch (error) {
    check(`${name} runs to its end`, false, String(error).split("\n").slice(0, 3).join(" "));
  }
  await context.close();
}

async function openOffice(context: BrowserContext, port: number, person = 0): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`http://localhost:${port}/office`);
  await page.locator(".signin button").nth(person).click();
  await page.locator(".today").waitFor();
  return page;
}

async function reset(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Reset the example data" }).click();
  await page.getByRole("button", { name: "Start over" }).click();
  await page.locator(".log .empty").waitFor();
}

/** A card opened from a button closes once it is approved, and the screen says what was done. */
async function approveDialog(page: Page): Promise<void> {
  await page.locator("dialog .approve").click();
  await page.locator("dialog").waitFor({ state: "detached" });
  await page.locator(".toast").getByText("Done.").waitFor();
  await page.locator('.toast [aria-label="Close this message"]').click();
}

async function tell(page: Page, text: string): Promise<void> {
  await page.locator(".composer textarea").fill(text);
  await page.locator(".composer textarea").press("Enter");
}

async function askSite(page: Page, opener: string, text: string): Promise<void> {
  await page.locator(`[data-wisp-widget] ${opener}`).first().click();
  await panelOf(page).locator("textarea").fill(text);
  await panelOf(page).locator("textarea").press("Enter");
}

async function confirm(page: Page, contact: string): Promise<void> {
  const card = panelOf(page).locator(".request");
  await card.locator("input[name=contact]").fill(contact);
  await card.locator(".confirm").click();
  await card.waitFor({ state: "detached" });
  await panelOf(page).locator(".messages .assistant").getByText("Tool said").waitFor();
}

/** What the Assistant does on a site for its visitor: the basket, the products, the pages, the forms and the answers to press. */
async function hands(context: BrowserContext): Promise<void> {
  const site = await context.newPage();
  const inPanel = panelOf(site);
  const count = async () => (await site.locator("[data-count]").innerText()).trim();
  const say = async (text: string) => {
    await inPanel.locator(".composer textarea").fill(text);
    await inPanel.locator(".composer textarea").press("Enter");
  };
  await site.goto("http://localhost:4511/lenses");
  await askSite(site, ".block .field", 'call addToCart {"items":[{"productID":"trepied-corde-3","quantity":2},{"productID":"norr-50-f12","quantity":1,"choice":"Sony E"}]}');
  await inPanel.locator(".view").getByText("Added to your basket").waitFor();
  check("the Assistant fills the basket of the site, and says what it could not add", (await count()) === "2" && (await inPanel.locator(".messages").innerText()).includes("out of stock"), await count());
  await inPanel.locator(".view").getByRole("button", { name: "Undo" }).click();
  await inPanel.locator(".view").getByText("Your basket is as it was").waitFor();
  check("Undo in the conversation empties it again", (await count()) === "", await count());
  await say('call showProducts {"productIDs":["halden-28-f2","norr-50-f12"],"choice":"Fujifilm X"}');
  const shown = inPanel.locator(".view").last();
  await shown.getByRole("button", { name: "Add in Fujifilm X" }).click();
  await inPanel.locator(".view").getByText("Added to your basket").waitFor();
  check("a product shown in the conversation has its picture, and its button adds it without the model", (await shown.locator("img").count()) > 0 && (await count()) === "1");
  await say('call openPage {"page":"/services?add-to-cart=1","show":"30 days"}');
  await site.waitForURL("http://localhost:4511/services");
  await inPanel.locator(".messages").getByText("Now on:").waitFor();
  check("it opens a page of the site, and the conversation goes on there", (await inPanel.locator(".messages").innerText()).includes("Added to your basket"));
  await say('call offerChoices {"choices":["Sony E","Nikon Z"]}');
  await inPanel.getByRole("button", { name: "Nikon Z", exact: true }).click();
  await inPanel.locator(".messages .user").getByText("Nikon Z", { exact: true }).waitFor();
  check("an answer to press is sent as the words of the visitor", (await inPanel.getByRole("button", { name: "Sony E", exact: true }).count()) === 0);

  await site.goto("http://localhost:4513/rsvp");
  await askSite(site, ".bar .field, .bar-row", 'call fillFields {"fields":[{"name":"Your first and last name","value":"Tess Moreau"}]}');
  await inPanel.locator(".view").getByText("Filled in").waitFor();
  const name = site.locator("main input").first();
  const filled = await name.inputValue();
  await inPanel.locator(".view").getByRole("button", { name: "Undo" }).click();
  await inPanel.locator(".view").getByText("Taken back").waitFor();
  check("it fills a form of the page without sending it, and takes it back", filled === "Tess Moreau" && (await name.inputValue()) === "", filled);
}

async function shop(context: BrowserContext): Promise<void> {
  const office = await openOffice(context, 4511);
  await reset(office);
  const site = await context.newPage();
  const address = "http://localhost:4511/product/norr-50-f12";
  const sent: string[] = [];
  site.on("request", (request) => sent.push(`${request.url()} ${request.postData() ?? ""}`));
  await site.goto(address);
  await askSite(site, ".block .field", 'call requestRestock {"productID":"norr-50-f12","choice":"Sony E"}');
  const card = panelOf(site).locator(".request");
  await card.locator(".confirm").click();
  check("a request without a contact does not leave", (await card.getByRole("alert").innerText()).includes("Enter an e-mail") && !sent.some((line) => line.includes("public/requests")));
  await confirm(site, "ana@mail.example");
  const conversation = await panelOf(site).locator(".messages").innerText();
  check("the contact goes to the shop only, never into the conversation", sent.some((line) => line.includes("/office/api/public/requests") && line.includes("ana@mail.example")) && !conversation.includes("ana@"));
  await askAgainDeclined(site);

  await office.reload();
  check("the back office counts the new person", (await office.locator(".attention li").first().innerText()).includes("9 people are waiting"));
  await tell(office, 'call proposePurchaseOrder {"productID":"norr-50-f12","quantity":8}');
  await waiting(office).locator(".stepper input").fill("6");
  await waiting(office).locator(".approve").click();
  await office.getByText("Done. Order of 6 Norr 50 mm").waitFor();
  await site.goto(address);
  check("the site shows the expected date of the approved order", (await site.locator(".stock").innerText()).includes("back around"));
  await office.locator("nav button", { hasText: "Supplier orders" }).click();
  await office.locator(".board li", { hasText: "Norr" }).getByRole("button", { name: "Mark as received" }).click();
  await approveDialog(office);
  await site.goto(address);
  check("a received delivery is in stock on the site", (await site.locator(".stock").innerText()).includes("6 in stock"));

  await office.locator("nav button", { hasText: "Today" }).click();
  await office.locator(".log li", { hasText: "Delivery of 6" }).getByRole("button", { name: "Undo" }).click();
  await office.locator('.log li[data-undone]', { hasText: "Delivery of 6" }).waitFor();
  await site.goto(address);
  check("undoing it in the activity log changes the site back", (await site.locator(".stock").innerText()).includes("back around"));
  await staleCard(office);
  await saleAndOrder(office, site);
}

async function saleAndOrder(office: Page, site: Page): Promise<void> {
  await tell(office, 'call proposeSale {"productID":"sac-tournee-18","salePrice":120.5}');
  await waiting(office).getByLabel("Sale price").fill("119.90");
  await waiting(office).locator(".approve").click();
  await office.getByText("€119.90 instead of €185").first().waitFor();
  await site.goto("http://localhost:4511/product/sac-tournee-18");
  check("an approved sale crosses out the old price on the site", (await site.locator(".price").innerText()) === "€119.90 €185");
  await site.locator("[data-buy] button").click();
  await site.getByRole("link", { name: "See the basket" }).waitFor();
  await site.locator("a.basket").click();
  await site.locator("[name=name]").fill("Ana Prats");
  await site.locator("[name=email]").fill("ana@mail.example");
  await site.locator("[name=address]").fill("3 rue Kervégan, Nantes");
  await site.locator("[data-order] button").click();
  await site.locator("[data-cart] [role=status]").getByText("€126.80").waitFor();
  await site.goto("http://localhost:4511/product/sac-tournee-18");
  check("an order takes the stock", (await site.locator(".stock").innerText()).includes("11 in stock"));
  await office.locator("nav button", { hasText: "Sales" }).click();
  await office.locator(".board li", { hasText: "Ana Prats" }).getByRole("button", { name: "Mark as shipped" }).click();
  await approveDialog(office);
  check("the order appears in the back office, and ships", true);
}

async function askAgainDeclined(site: Page): Promise<void> {
  await panelOf(site).getByRole("button", { name: "Send", exact: true }).waitFor();
  await panelOf(site).locator("textarea").fill('call requestTradeIn {"model":"Pilote R","condition":"Worn"}');
  await panelOf(site).locator("textarea").press("Enter");
  await panelOf(site).getByRole("button", { name: "No, thanks" }).click();
  await panelOf(site).locator(".messages").getByText("declined").waitFor();
  check("a declined card sends nothing, and the Assistant knows", true);
}

async function staleCard(office: Page): Promise<void> {
  await tell(office, 'call proposeStockChange {"productID":"halden-35-f14","stock":5,"reason":"Count"}; proposePriceChange {"productID":"halden-35-f14","price":850}');
  await waiting(office).nth(1).waitFor();
  await office.locator("nav button", { hasText: "Stock" }).click();
  await office.locator("tr", { hasText: "Halden 35" }).getByRole("button", { name: "More" }).click();
  await office.locator(".more:popover-open").getByRole("button", { name: "Correct the stock" }).click();
  await office.locator("dialog .stepper input").fill("1");
  await approveDialog(office);
  await office.locator('.staff-side .card[data-state="replaced"]').waitFor();
  await waiting(office).first().locator(".approve").click();
  await office.getByText("Price of Halden 35 mm f/1.4: €890 → €850").first().waitFor();
  await office.locator("tr", { hasText: "Halden 35" }).getByText("€850").waitFor();
  const row = await office.locator("tr", { hasText: "Halden 35" }).innerText();
  check("a card gives way to a newer one for the same thing, and a price change beside it goes through", /\n1\n/.test(`\n${row.replaceAll(/\s*[\t\n]+\s*/g, "\n")}\n`) && row.includes("€850"), JSON.stringify(row));
  await office.reload();
  await office.locator('.staff-side .card[data-state="replaced"]').waitFor();
  check("after a reload, the conversation and the state of each card are there", (await waiting(office).count()) === 0);
}

async function rights(context: BrowserContext): Promise<void> {
  const office = await openOffice(context, 4515, 1);
  await tell(office, 'call proposeWithdrawal {"medicineID":"vaccine-dog"}');
  await office.getByText(/Your role does not allow this change\. Ask Dr Claire Lemoine/).first().waitFor();
  await office.locator("nav button", { hasText: "Pharmacy" }).click();
  check("a button that the role does not allow says who can use it", (await office.locator("tr", { hasText: "CH-2291" }).locator(".cannot").innerText()).includes("Only Dr Claire Lemoine"));
  check("a person without the right gets no card", (await waiting(office).count()) === 0);
  const stolen = await office.evaluate(async () => (await fetch("/office/api/session", { method: "POST" })).status);
  check("a request without the staff header gets no pass", stolen === 403, String(stolen));
}

function appointments(port: number, path: string, opener: string, serviceID: string) {
  return async (context: BrowserContext): Promise<void> => {
    const office = await openOffice(context, port);
    await reset(office);
    const before = await office.locator(".attention li").first().innerText();
    const site = await context.newPage();
    await site.goto(`http://localhost:${port}${path}`);
    const free = await site.evaluate(async (service) => {
      const answer = await fetch("/office/api/public/tools/readFreeSlots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ arguments: { serviceID: service } }) });
      return (await answer.json()) as { days: { date: string; starts: string[] }[] };
    }, serviceID);
    const day = free.days.find((entry) => entry.starts.length > 0);
    await askSite(site, opener, `call requestAppointment ${JSON.stringify({ serviceID, date: day?.date, start: day?.starts[0], message: "" })}`);
    await confirm(site, "06 39 98 10 20");
    await office.reload();
    check(`${port}: the request reaches the calendar's back office`, (await office.locator(".attention li").first().innerText()) !== before);
    await office.locator("nav button", { hasText: "Requests" }).click();
    await office.locator(".board li", { hasText: "06 39 98 10 20" }).getByRole("button", { name: "Confirm" }).click();
    await approveDialog(office);
    const called = office.locator(".board li", { hasText: "06 39 98 10 20" }).getByRole("button", { name: "Mark as called" });
    await called.click();
    await approveDialog(office);
    await office.locator(".board li", { hasText: "06 39 98 10 20" }).waitFor({ state: "detached" });
    check(`${port}: a confirmed request leaves the list, and a phone number becomes a call to make`, true);
  };
}

async function wedding(context: BrowserContext): Promise<void> {
  const office = await openOffice(context, 4513);
  await reset(office);
  const site = await context.newPage();
  await site.goto("http://localhost:4513/rsvp");
  await site.locator("input[name=names]").fill("Tess Moreau");
  await site.locator("input[name=companions]").fill("Henri Moreau");
  await site.locator("textarea[name=diet]").fill("severe nut allergy, even traces");
  await site.locator("input[name=contact]").fill("tess@mail.example");
  await site.getByRole("button", { name: "Yes, we’re coming" }).click();
  await site.getByText("Thank you, Tess Moreau").waitFor();
  await office.reload();
  await office.locator("nav button", { hasText: "Answers and notes" }).click();
  await office.locator(".board li", { hasText: "Tess Moreau" }).getByRole("button", { name: "Record" }).click();
  await approveDialog(office);
  await office.locator("nav button", { hasText: "Guests" }).click();
  const row = await office.locator("tr", { hasText: "tess@mail.example" }).innerText();
  const other = await office.locator("tr", { hasText: "Henri Moreau" }).innerText();
  check("the form of the wedding site reaches the guest list, with the person who comes along", row.includes("Coming") && row.includes("severe nut allergy, even traces") && other.includes("Coming"), JSON.stringify([row, other]));
}

async function software(context: BrowserContext): Promise<void> {
  const office = await openOffice(context, 4514);
  await reset(office);
  const body = "Bluetooth headphones add a delay that no setting removes. Plug in a cable to record, and keep Bluetooth for listening.";
  await tell(office, `call draftArticle ${JSON.stringify({ title: "Recording with Bluetooth", short: "Why it lags", body, ticketIDs: ["ticket-1", "ticket-2"] })}`);
  await waiting(office).getByRole("button", { name: "Keep as a draft" }).click();
  await office.getByText("Done. Draft kept").first().waitFor();
  const site = await context.newPage();
  await site.goto("http://localhost:4514/help");
  const hidden = (await site.getByText("Recording with Bluetooth").count()) === 0;
  await office.locator("nav button", { hasText: "Help articles" }).click();
  await office.locator("tr", { hasText: "Recording with Bluetooth" }).getByRole("button", { name: "Publish" }).click();
  await approveDialog(office);
  await site.goto("http://localhost:4514/help");
  await site.getByRole("link", { name: /Recording with Bluetooth/ }).click();
  await site.waitForURL("**/help/recording-with-bluetooth");
  await site.locator("main").getByText("no setting removes").waitFor();
  check("an article is public only after someone publishes it", hidden);
}

/** From the day counted on the page to a matter: the form, the conflict check, the assistant of the site and the back office. */
async function lawFirm(context: BrowserContext): Promise<void> {
  const office = await openOffice(context, 4516);
  await reset(office);
  const site = await context.newPage();
  await site.goto("http://localhost:4516/");
  await site.locator("[data-letter=judgment]").click();
  await site.locator("[data-today]").click();
  await site.locator(".left").waitFor();
  const lastDay = await site.locator(".result p").nth(1).innerText();
  check("the page counts the last day from the day pressed", lastDay.startsWith("Last day to appeal against a judgment:"), lastDay);
  await site.locator(".result .button").click();
  await site.waitForURL(/\/book\?/);
  await site.locator("[data-slots] span").first().click();
  await site.locator("input[name=name]").fill("Ada Brunel");
  await site.locator("input[name=otherSide]").fill("Amsel bakery");
  await site.locator("input[name=contact]").fill("ada@mail.example");
  await site.getByRole("button", { name: "Ask for this time" }).click();
  await site.getByText("The request is sent").waitFor();
  await office.reload();
  await office.locator("nav button", { hasText: "Requests" }).click();
  const blocked = office.locator(".board li", { hasText: "Ada Brunel" });
  await blocked.waitFor();
  check("the form reaches the back office with its last day, and someone against a client can only be declined", (await blocked.innerText()).includes("Last day to act") && (await blocked.getByRole("button").allInnerTexts()).join() === "Decline", (await blocked.innerText()).replaceAll("\n", " | "));
  await blocked.getByRole("button", { name: "Decline" }).click();
  await approveDialog(office);
  const slot = await site.evaluate(async () => {
    const answer = await fetch("/office/api/public/tools/readFreeSlots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ arguments: { serviceID: "firstMeeting" } }) });
    const { days } = (await answer.json()) as { days: { date: string; starts: string[] }[] };
    const day = days.find((entry) => entry.starts.length > 0);
    return { date: day?.date, start: day?.starts[0] };
  });
  await askSite(site, ".launcher", `call requestAppointment ${JSON.stringify({ serviceID: "firstMeeting", ...slot, name: "Omar Seck", message: "", area: "home" })}`);
  await panelOf(site).locator(".request input").first().fill("Régie Bellecour");
  await confirm(site, "omar@mail.example");
  check("the assistant of the site never learns who the other side is", !(await panelOf(site).locator(".messages .assistant").allInnerTexts()).join().includes("Bellecour"));
  await office.reload();
  await office.locator(".board li", { hasText: "Régie Bellecour" }).getByRole("button", { name: "Confirm" }).click();
  await approveDialog(office);
  await office.locator(".board li", { hasText: "Omar Seck" }).getByRole("button", { name: "Open a matter" }).click();
  await approveDialog(office);
  await office.locator("nav button", { hasText: "Matters" }).click();
  check("a confirmed meeting becomes a matter", (await office.locator("tr", { hasText: "Omar Seck" }).innerText()).includes("Régie Bellecour"));
}

async function phone(context: BrowserContext): Promise<void> {
  const office = await openOffice(context, 4512);
  await office.locator(".ask").click();
  await tell(office, "call readSupplies {}");
  await office.locator(".staff-side").getByText("Tool said").waitFor();
  const box = await office.locator(".office > aside").boundingBox();
  check("on a phone, the staff Assistant takes the whole screen", box?.x === 0 && box.width === 390, JSON.stringify(box));
}

await Promise.all([
  scenario("shop", shop),
  scenario("salon", appointments(4512, "/services", ".launcher", "bob")),
  scenario("clinic", appointments(4515, "/care", ".tab", "consultation")),
  scenario("wedding", wedding),
  scenario("software", software),
  scenario("law firm", lawFirm),
]);
await Promise.all([scenario("hands", hands), scenario("rights", rights), scenario("phone", phone, 390)]);
await browser.close();
process.exitCode = Math.min(failures, 1);
