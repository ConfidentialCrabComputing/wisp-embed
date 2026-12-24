import { expect, it } from "vitest";
import { businesses } from "../demo/businesses.js";
import type { ShopProduct } from "../demo/f8.js";
import { daysAfter, rows } from "../node/business.js";
import type { Arguments, Business, StaffMember, StoredRecord } from "../node/business.js";
import { createEngine } from "../node/engine.js";
import type { Engine } from "../node/engine.js";

const contacts = /mail\.example|06 39/;

function officeOf(key: string) {
  const business = businesses.find((entry) => entry.key === key) as Business;
  const engine = createEngine(business, undefined, () => undefined);
  const [owner, other] = business.staff as [StaffMember, StaffMember];
  const approve = (tool: string, args: Arguments = {}, values: Record<string, unknown> = {}) => engine.apply(engine.propose(tool, args, owner).proposalID, values, owner);
  return { engine, owner, other, approve };
}

const waitingIn = (engine: Engine) => engine.read("readMessages", {}) as { drafts: Record<string, string>[]; messages: { messageID: string; state: string; subject: string }[] };

const lenses = ["halden-28-f2", "halden-35-f14", "takumi-50-f18-serviced"];
const productOf = (engine: Engine, productID: string) => rows<ShopProduct>(engine.data(), "products").find((item) => item.recordID === productID) as ShopProduct;
const salesOf = (engine: Engine) => lenses.map((productID) => productOf(engine, productID).sale);

it("puts several products on sale with one card, without the ones that the person left out", () => {
  const { engine, owner, approve } = officeOf("f8");
  const ends = daysAfter(new Date(), 4);
  const card = engine.propose("proposeSales", { productIDs: lenses, percentOff: 30, ends }, owner);
  expect(card.fields.filter((field) => field.tick).map(({ label, before, value, tick }) => [label, before, value, tick])).toEqual([
    ["Halden 28 mm f/2", "620", "434", "in"],
    ["Halden 35 mm f/1.4", "890", "623", "in"],
    ["Takumi 50 mm f/1.8 (1974)", "145", "133", "out"],
  ]);
  expect(card.note).toContain("That is €145 for Takumi 50 mm f/1.8 (1974).");
  expect(() => engine.apply(card.proposalID, { "halden-28-f2": "", "halden-35-f14": "" }, owner)).toThrow("Tick at least one product");
  const applied = engine.apply(card.proposalID, { "halden-35-f14": "", "halden-28-f2": "1" }, owner);
  expect(applied).toMatchObject({ state: "applied", summary: `Sale of −30% until ${ends}: Halden 28 mm f/2` });
  expect(salesOf(engine)).toEqual([434, null, 145]);
  expect(engine.office(owner).log[0]?.changes).toEqual([{ label: "Halden 28 mm f/2", before: "620 €", after: "434 €" }, { label: "Ends", before: "—", after: ends }]);
  engine.undo(String(applied.entryID), owner);
  expect(salesOf(engine)).toEqual([null, null, 145]);
  expect(approve("proposeSales", { productIDs: lenses, percentOff: 30 }, { "takumi-50-f18-serviced": "133" }).state).toBe("applied");
  expect(salesOf(engine)).toEqual([434, 623, 133]);
});

it("never raises a price with a sale, and refuses a percentage or a product that makes no sense", () => {
  const { engine, owner } = officeOf("f8");
  const card = engine.propose("proposeSales", { productIDs: lenses, percentOff: 10 }, owner);
  expect(card.fields.map((field) => field.name)).not.toContain("takumi-50-f18-serviced");
  expect(card.note).toContain("already cost less: Takumi");
  for (const args of [{ productIDs: lenses, percentOff: 0 }, { productIDs: lenses, percentOff: 95 }, { productIDs: [], percentOff: 10 }, { productIDs: ["nothing"], percentOff: 10 }, { productIDs: lenses, percentOff: 10, ends: "2020-01-01" }, { productIDs: ["takumi-50-f18-serviced"], percentOff: 10 }]) {
    expect(() => engine.propose("proposeSales", args, owner)).toThrow();
  }
});

it("makes the card on several products stale once one of them changed, and asks for the right", () => {
  const { engine, owner, other, approve } = officeOf("f8");
  const card = engine.propose("proposeSales", { productIDs: lenses, percentOff: 10 }, owner);
  approve("proposePriceChange", { productID: "halden-35-f14", price: 900 });
  expect(engine.apply(card.proposalID, {}, owner).state).toBe("stale");
  expect(salesOf(engine)).toEqual([null, null, 145]);
  expect(() => engine.propose("proposeSales", { productIDs: lenses, percentOff: 10 }, other)).toThrow("Your role does not allow this change");
});

it("ships an order that the Assistant found, without a word about the buyer", () => {
  const { engine, owner } = officeOf("f8");
  engine.publicRequest({ requestID: crypto.randomUUID(), tool: "placeOrder", arguments: { items: [{ productID: "m42-ring-sony-e", mount: "", quantity: 1, price: 29 }], total: 35.9, name: "Zelda Quill", address: "9 rue Cachée, Lyon" }, contact: "zelda@mail.example" });
  const read = engine.read("readSales", { state: "toShip" }) as { orders: { saleID: string }[] };
  expect(JSON.stringify(read)).not.toMatch(/Zelda|Cachée|mail\.example/);
  const card = engine.propose("shipSale", { saleID: read.orders[0]?.saleID }, owner);
  expect(`${card.title} ${card.note}`).not.toMatch(/Zelda|mail\.example/);
  expect(card.about.map((line) => line.value).join(" ")).toContain("Zelda Quill");
  expect(engine.apply(card.proposalID, {}, owner)).toMatchObject({ state: "applied", undoable: false });
  expect(() => engine.propose("shipSale", { saleID: read.orders[0]?.saleID }, owner)).toThrow("does not wait for shipping");
});

it("finds a message that was kept, and sends it", () => {
  const shop = officeOf("f8");
  shop.approve("proposeStockChange", { productID: "norr-50-f12", stock: 6 });
  shop.approve("draftRestockMessage", { productID: "norr-50-f12", message: "Hello, it is back." }, { outcome: "draft" });
  expect(waitingIn(shop.engine).drafts).toMatchObject([{ product: "Norr 50 mm f/1.2", people: 8 }]);
  expect(shop.approve("sendMessage", { messageID: waitingIn(shop.engine).drafts[0]?.messageID }).state).toBe("applied");
  expect(waitingIn(shop.engine).drafts).toEqual([]);

  const wedding = officeOf("noces");
  wedding.approve("proposeAnswer", { requestID: "answer-1" });
  wedding.approve("draftSupplierNote", { weddingID: "lea-theo", supplier: "Florist", note: "Please bring olive branches." }, { outcome: "draft" });
  expect(wedding.approve("sendNote", { noteID: waitingIn(wedding.engine).drafts[0]?.noteID }).state).toBe("applied");
  const [call] = waitingIn(wedding.engine).messages;
  expect(call).toMatchObject({ state: "toCall" });
  expect(JSON.stringify(waitingIn(wedding.engine))).not.toMatch(contacts);
  const card = wedding.engine.propose("markCalled", { messageID: call?.messageID }, wedding.owner);
  expect(`${card.title} ${card.note}`).not.toMatch(contacts);
  expect(card.about[0]).toEqual({ label: "To", value: "06 39 98 30 12" });
  expect(wedding.engine.apply(card.proposalID, {}, wedding.owner).state).toBe("applied");
  expect(waitingIn(wedding.engine).messages).toEqual([]);

  const support = officeOf("orbit");
  expect(() => support.engine.propose("sendReply", { ticketID: "ticket-1" }, support.owner)).toThrow("No reply was kept");
  for (const ticketID of ["ticket-1", "ticket-2"]) {
    support.approve("draftReply", { ticketID, reply: "Hello, plug in a cable to record." }, { outcome: "draft" });
  }
  expect(waitingIn(support.engine).drafts.map((draft) => draft.ticketID)).toEqual(["ticket-1", "ticket-2"]);
  expect(support.approve("sendReplies").summary).toBe("2 replies sent");
});

it("never marks a draft as sent with the tool of another kind of draft", () => {
  const { engine, owner, approve } = officeOf("vet");
  approve("draftReminders", { message: "Hello, the vaccine is due soon." }, { outcome: "draft" });
  approve("draftReply", { requestID: "request-1", message: "Hello, which day suits you?" }, { outcome: "draft" });
  const { drafts } = waitingIn(engine);
  const idOf = (kind: string) => drafts.find((draft) => draft.kind === kind)?.draftID;
  expect(() => engine.propose("sendDraft", { draftID: idOf("Vaccine reminder") }, owner)).toThrow("sendReminders");
  expect(() => engine.propose("sendReminders", { draftID: idOf("Reply") }, owner)).toThrow("sendDraft");
  expect(approve("sendReminders", { draftID: idOf("Vaccine reminder") }).state).toBe("applied");
  expect(approve("sendDraft", { draftID: idOf("Reply") }).state).toBe("applied");
  expect(waitingIn(engine).drafts).toEqual([]);
});

it("tells the staff Assistant when a first colour leaves no time for the skin test", () => {
  const { engine } = officeOf("bob");
  const requests = rows<StoredRecord & { firstTime: string; date: string }>(engine.data(), "requests");
  const first = requests.find((request) => request.firstTime === "yes") as (typeof requests)[number];
  const read = () => (engine.read("readRequests", {}) as { requests: { requestID: string; language: string; tooSoonForFirstColour?: boolean }[] }).requests;
  expect(read().map((request) => request.tooSoonForFirstColour)).toEqual([false, undefined]);
  first.date = daysAfter(new Date(), 1);
  expect(read()[0]).toMatchObject({ requestID: first.recordID, language: "en", tooSoonForFirstColour: true });
});
