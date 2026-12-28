import { describe, expect, it, vi } from "vitest";
import { businesses } from "../demo/businesses.js";
import { conflictOf } from "../demo/lawMatters.js";
import { countFrom } from "../demo/lawLimits.js";
import type { LawLetter } from "../src/packs/lawFirm.js";
import { daysAfter, rows } from "../node/business.js";
import type { Arguments, Business, StaffMember } from "../node/business.js";
import { createEngine } from "../node/engine.js";
import { createPostman } from "../node/outbox.js";
import type { Engine } from "../node/engine.js";
import { proposalSchema } from "../src/contract.js";
import type { ViewAction } from "../src/office/view.js";
import { publicAssistantOf, staffAssistantOf } from "../src/pack.js";
import { packOf } from "../src/packs.js";

const engineOf = (business: Business) => createEngine(business, undefined, () => undefined);
const ownerOf = (business: Business) => business.staff[0] as StaffMember;
const businessOf = (key: string) => businesses.find((business) => business.key === key) as Business;

function actionsOf(engine: Engine, owner: StaffMember): ViewAction[] {
  const all = engine.office(owner).views.flatMap((view) => {
    if (view.kind === "table") {
      return [...view.rows, ...(view.groups ?? []).flatMap((group) => group.rows)].flatMap((row) => row.actions);
    }
    if (view.kind === "board") {
      return view.lanes.flatMap((lane) => lane.cards.flatMap((card) => card.actions));
    }
    return view.days.flatMap((day) => day.columns.flatMap((column) => column.entries.flatMap((entry) => entry.actions)));
  });
  return all.filter((action) => !action.show && !action.ask);
}

describe.each(businesses.map((business) => [business.key, business] as const))("%s", (_key, business) => {
  it("runs every tool that its pack declares, and no change without a level", () => {
    const { staff, public: open } = business.pack;
    const ran: Record<string, object> = { read: business.reads, draft: business.changes, change: business.changes };
    const asked: Record<string, object> = { read: business.publicReads, request: business.publicRequests };
    for (const tool of staff.tools.filter((entry) => entry.level !== "act")) {
      expect(Object.hasOwn(ran[tool.level] ?? {}, tool.name), tool.name).toBe(true);
    }
    for (const tool of open.tools.filter((entry) => entry.level !== "act" && entry.name !== "readCart")) {
      expect(Object.hasOwn(asked[tool.level] ?? {}, tool.name), tool.name).toBe(true);
    }
    expect(packOf(business.pack.key)).toBe(business.pack);
  });

  it("lets its staff Assistant do everything that a button does, and open every screen", () => {
    const { tools } = business.pack.staff;
    expect(Object.keys(business.changes).filter((name) => !tools.some((tool) => tool.name === name))).toEqual([]);
    expect(tools.length).toBeLessThanOrEqual(128);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    const { enum: screens } = tools.find((tool) => tool.name === "openScreen")?.parameters.properties.screen as { enum: string[] };
    expect([...screens].sort()).toEqual(["today", ...engineOf(business).office(ownerOf(business)).views.map((view) => view.key)].sort());
  });

  it("never shows a contact to its staff Assistant", () => {
    const engine = engineOf(business);
    for (const name of Object.keys(business.reads)) {
      const read = () => {
        try {
          return JSON.stringify(engine.read(name, {}));
        } catch (error) {
          return String(error);
        }
      };
      expect(read(), name).not.toMatch(/mail\.example|06 39/);
    }
  });

  it("offers only buttons that give a valid card, and undoes each one", () => {
    const owner = ownerOf(business);
    const actions = actionsOf(engineOf(business), owner);
    expect(actions.length).toBeGreaterThan(3);
    for (const action of actions) {
      const engine = engineOf(business);
      const before = JSON.stringify(engine.office(owner).views);
      const proposal = proposalSchema.parse(engine.propose(action.tool, action.arguments, owner));
      const applied = engine.apply(proposal.proposalID, { outcome: proposal.outcomes.at(-1)?.key }, owner);
      expect(applied.state, action.tool).toBe("applied");
      if (engine.office(owner).log[0]?.undoable) {
        engine.undo(String(applied.entryID), owner);
        expect(JSON.stringify(engine.office(owner).views), action.tool).toBe(before);
      }
    }
  });
});

it("writes prompts that name the business and stay free of template slots", () => {
  for (const business of businesses) {
    for (const assistant of [publicAssistantOf(business.pack, "A {{b}} C"), staffAssistantOf(business.pack, "A {{b}} C")]) {
      expect(assistant.prompt.template).toContain("A { {b}} C");
      expect(assistant.prompt.template).not.toMatch(/\[\[|\{\{/);
    }
  }
});

function request(engine: Engine, tool: string, args: Arguments, contact = "ana@mail.example"): void {
  engine.publicRequest({ requestID: crypto.randomUUID(), tool, arguments: args, contact });
}

it("books a slot once, and never over another appointment", () => {
  const business = businessOf("bob");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const free = engine.publicRead("readFreeSlots", { serviceID: "bob" }) as { days: { date: string; starts: string[] }[] };
  const day = free.days.find((entry) => entry.starts.length > 0);
  const slot = { serviceID: "bob", date: day?.date, start: day?.starts[0], message: "" };
  let refused = 0;
  for (let count = 0; count < 4; count += 1) {
    try {
      request(engine, "requestAppointment", slot, `person${count}@mail.example`);
    } catch (error) {
      expect(String(error)).toContain("no longer free");
      refused += 1;
    }
  }
  expect(refused).toBeGreaterThan(0);
  const starts = (engine.publicRead("readFreeSlots", { serviceID: "bob" }) as typeof free).days.find((entry) => entry.date === slot.date)?.starts;
  expect(starts).not.toContain(slot.start);
  const waiting = (engine.read("readRequests", {}) as { requests: { requestID: string; date: string; start: string; freeWith: string[] }[] }).requests.filter((entry) => entry.date === slot.date && entry.start === slot.start);
  for (const entry of waiting) {
    const proposal = engine.propose("proposeAppointment", { requestID: entry.requestID }, owner);
    expect(engine.apply(proposal.proposalID, {}, owner).state).toBe("applied");
  }
  const [taken] = (rows(engine.data(), "appointments") as unknown as { personID: string; date: string; start: string }[]).filter((entry) => entry.date === slot.date && entry.start === slot.start);
  expect(() => engine.propose("proposeBooking", { serviceID: "bob", date: slot.date, start: slot.start, personID: taken?.personID, who: "Someone" }, owner)).toThrow("is not free");
  expect(() => engine.publicCard("requestAppointment", { ...slot, start: "03:00" })).toThrow("no longer free");
});

it("adds an unknown guest instead of changing someone else", () => {
  const business = businessOf("noces");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  request(engine, "sendAnswer", { names: "Someone New", coming: true, diet: "nuts", message: "" });
  const answers = (engine.read("readRequests", {}) as { answers: { requestID: string; names: string }[] }).answers;
  const proposal = engine.propose("proposeAnswer", { requestID: answers.find((entry) => entry.names === "Someone New")?.requestID }, owner);
  expect(proposal.title).toBe("Add Someone New to the guests");
  engine.apply(proposal.proposalID, {}, owner);
  expect(rows(engine.data(), "guests").filter((guest) => guest.name === "Someone New")).toMatchObject([{ answer: "yes", diet: "nuts" }]);
});

it("shows an article to the public only once it is published", () => {
  const business = businessOf("orbit");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const body = "Bluetooth headphones add a delay that no setting removes. Plug in a cable to record, and keep Bluetooth for listening.";
  engine.apply(engine.propose("draftArticle", { title: "Recording with Bluetooth", short: "Why it lags", body, ticketIDs: ["ticket-1", "ticket-2", "ticket-3", "ticket-4", "unknown"] }, owner).proposalID, { outcome: "draft" }, owner);
  const search = () => JSON.stringify(engine.publicRead("readHelp", { search: "bluetooth" }));
  expect(search()).not.toContain("no setting removes");
  engine.apply(engine.propose("proposeArticlePublication", { articleID: "recording-with-bluetooth", published: true }, owner).proposalID, {}, owner);
  expect(search()).toContain("no setting removes");
  expect(engine.office(owner).attention.some((item) => item.key === "topic-latency")).toBe(false);
});

const rowsOfTomorrow = () => daysAfter(new Date(), 1);

const approve = (engine: Engine, owner: StaffMember, tool: string, args: Arguments, values: Record<string, unknown> = {}) => engine.apply(engine.propose(tool, args, owner).proposalID, values, owner);

it("never undoes a move into a slot that someone else took", () => {
  const business = businessOf("bob");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const first = (engine.publicRead("readFreeSlots", { serviceID: "bob" }) as { days: { date: string; starts: string[] }[] }).days.find((day) => day.starts.length > 3);
  const book = (who: string, start = "") => approve(engine, owner, "proposeBooking", { serviceID: "bob", date: first?.date, start: start || first?.starts[0], who });
  book("Ada");
  const ada = rows(engine.data(), "appointments").find((entry) => entry.who === "Ada");
  const free = (engine.read("readFreeSlots", { serviceID: "bob" }) as { days: { date: string; slots: { start: string; people: string[] }[] }[] }).days.find((day) => day.date === first?.date)?.slots.filter((slot) => slot.people.includes(String(ada?.personID)));
  const moved = approve(engine, owner, "proposeMove", { appointmentID: ada?.recordID, start: free?.at(-1)?.start });
  approve(engine, owner, "proposeBooking", { serviceID: "bob", date: first?.date, start: first?.starts[0], who: "Eve", personID: ada?.personID });
  expect(() => engine.undo(String(moved.entryID), owner)).toThrow("already has");
  expect(rows(engine.data(), "appointments").find((entry) => entry.who === "Ada")?.start).toBe(free?.at(-1)?.start);
});

it("confirms an appointment by e-mail, and says so only when the e-mail left", async () => {
  const business = businessOf("bob");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const answers = [new Response("{}"), new Response("", { status: 500 }), new Response("{}")];
  const sent: string[] = [];
  vi.stubGlobal("fetch", (_address: string, options: { body: string }) => {
    sent.push(options.body);
    return Promise.resolve(answers.shift());
  });
  const deliver = createPostman(engine, { name: "bob studio", address: "hello@bobstudio.example" }, "http://mailbox.example");
  const titles = () => engine.office(owner).log.map((entry) => entry.title).join("|");
  approve(engine, owner, "proposeAppointment", { requestID: "request-2" });
  await deliver();
  expect(sent[0]).toContain("nadege@mail.example");
  expect(sent[0]).toContain("Hello Nadège Lopez");
  expect(titles()).toContain("E-mail sent: Your appointment at bob studio is confirmed");
  approve(engine, owner, "draftReply", { requestID: "request-2", message: "See you soon at the salon." }, { outcome: "draft" });
  approve(engine, owner, "sendDraft", { draftID: rows(engine.data(), "drafts")[0]?.recordID });
  await deliver();
  expect(titles()).toContain("E-mail did not leave");
  approve(engine, owner, "sendAgain", { messageID: rows(engine.data(), "outbox").find((message) => message.state === "failed")?.recordID });
  await Promise.all([deliver(), deliver()]);
  expect(sent).toHaveLength(3);
  approve(engine, owner, "proposeAppointment", { requestID: "request-1" });
  await deliver();
  expect(sent).toHaveLength(3);
  expect(JSON.stringify(engine.office(owner).views)).toContain("Calls to make");
  vi.unstubAllGlobals();
});

it("writes to each family about its own animal, and keeps the reminder open until then", () => {
  const business = businessOf("vet");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  approve(engine, owner, "draftReminders", { message: "Hello, a vaccine is due soon." }, { outcome: "draft" });
  const [draft] = rows(engine.data(), "drafts");
  expect(rows(engine.data(), "outbox")).toHaveLength(0);
  approve(engine, owner, "sendReminders", { draftID: draft?.recordID });
  const messages = rows(engine.data(), "outbox");
  expect(messages.map((message) => message.state).sort()).toEqual(["toCall", "toSend", "toSend", "toSend", "toSend"]);
  expect(messages.find((message) => message.contact === "rey@mail.example")?.body).toContain("Oslo: DHPPi vaccine");
});

it("receives a new lot of medicine beside the old one, and keeps what is missing on order", () => {
  const business = businessOf("vet");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  approve(engine, owner, "proposeMedicineOrder", { medicineID: "vaccine-dog", quantity: 20 });
  approve(engine, owner, "receiveMedicine", { medicineID: "vaccine-dog" }, { quantity: 15, lot: "CH-3000", expires: "2028-01-31" });
  const lots = rows(engine.data(), "medicines").filter((entry) => entry.name === "Dog vaccine DHPPi");
  expect(lots.map((entry) => [entry.lot, entry.left, entry.ordered]).sort()).toEqual([["CH-2291", 14, 5], ["CH-3000", 15, 0]]);
});

it("never sends the caterer a list of diets that is not complete, or that changed since", () => {
  const business = businessOf("noces");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const draft = { weddingID: "lea-theo", supplier: "Caterer", note: "Everyone who is coming, with their diets." };
  expect(() => engine.propose("draftSupplierNote", draft, owner)).toThrow("Record the answer of Hélène Garnier first");
  approve(engine, owner, "proposeAnswer", { requestID: "answer-1" });
  const card = engine.propose("draftSupplierNote", draft, owner);
  expect(JSON.stringify(card.about)).toContain("Hélène Garnier: nuts");
  approve(engine, owner, "draftSupplierNote", draft, { outcome: "draft" });
  approve(engine, owner, "proposeGuestChange", { guestID: "oscar-lindt", answer: "yes" });
  expect(engine.apply(card.proposalID, { outcome: "send" }, owner).state).toBe("replaced");
  expect(() => engine.propose("sendNote", { noteID: rows(engine.data(), "notes")[0]?.recordID }, owner)).toThrow("changed since");
  expect(engine.office(owner).attention.find((item) => item.key === "caterer-lea-theo")?.title).toContain("changed since");
  expect(rows(engine.data(), "guests").find((guest) => guest.name === "Hélène Garnier")).toMatchObject({ arrival: "Chiusi at 14:10", contact: "helene@mail.example", diet: "nuts" });
});

it("keeps the missing part of a delivery on order", () => {
  const business = businessOf("f8");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  approve(engine, owner, "receiveOrder", { orderID: "order-1" }, { received: 1 });
  expect(rows(engine.data(), "orders")[0]).toMatchObject({ state: "ordered", received: 1, quantity: 4 });
  expect(() => approve(engine, owner, "receiveOrder", { orderID: "order-1" }, { received: 0 })).toThrow("1 to 3");
  approve(engine, owner, "receiveOrder", { orderID: "order-1" });
  expect(rows(engine.data(), "orders")[0]).toMatchObject({ state: "received", received: 4 });
});

it("takes one order for one ID, at the price that the buyer saw", () => {
  const engine = engineOf(businessOf("f8"));
  const bag = () => rows(engine.data(), "products").find((item) => item.recordID === "sac-tournee-18");
  const order = { requestID: crypto.randomUUID(), tool: "placeOrder", arguments: { items: [{ productID: "sac-tournee-18", quantity: 1, price: 185 }], total: 185, name: "Ana", address: "Nantes" }, contact: "ana@mail.example" };
  expect(() => engine.publicRequest({ ...order, requestID: crypto.randomUUID(), arguments: { ...order.arguments, total: 100 } })).toThrow("The total is now €185");
  engine.publicRequest(order);
  engine.publicRequest(order);
  expect(bag()?.stock).toBe(11);
  expect(rows(engine.data(), "sales")).toHaveLength(1);
});

it("never sends again a message that is no longer true", async () => {
  const business = businessOf("bob");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no mailbox")));
  const deliver = createPostman(engine, { name: "bob studio", address: "hello@bobstudio.example" }, "http://mailbox.example");
  approve(engine, owner, "proposeAppointment", { requestID: "request-2" });
  await deliver();
  const failed = rows(engine.data(), "outbox")[0]?.recordID;
  approve(engine, owner, "proposeCancellation", { appointmentID: rows(engine.data(), "appointments").find((entry) => entry.who === "Nadège Lopez")?.recordID });
  expect(() => engine.propose("sendAgain", { messageID: failed }, owner)).toThrow("already done");
  expect(rows(engine.data(), "outbox").map((message) => message.state).sort()).toEqual(["dropped", "toSend"]);
  vi.unstubAllGlobals();
});

it("refuses a time that does not exist, that is past or that the calendar cannot show", () => {
  const business = businessOf("bob");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const day = (engine.publicRead("readFreeSlots", { serviceID: "bob" }) as { days: { date: string; starts: string[] }[] }).days.find((entry) => entry.starts.length > 0);
  const book = (date: string | undefined, start: string | undefined) => () => engine.propose("proposeBooking", { serviceID: "bob", date, start, who: "Ada" }, owner);
  expect(book(day?.date, "10:75")).toThrow("14:30");
  expect(book("2020-01-07", "11:00")).toThrow("already past");
  expect(book("2099-01-06", "11:00")).toThrow("goes until");
  const withMail = approve(engine, owner, "proposeBooking", { serviceID: "bob", date: day?.date, start: day?.starts[0], who: "Ada" }, { contact: "ada@mail.example" });
  expect(engine.office(owner).log.find((entry) => entry.entryID === withMail.entryID)?.undoable).toBe(false);
});

it("never brings a withdrawn lot back, and keeps one record for one lot", () => {
  const business = businessOf("vet");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const receive = (values: Record<string, unknown>) => approve(engine, owner, "receiveMedicine", { medicineID: "vaccine-dog" }, values);
  approve(engine, owner, "proposeWithdrawal", { medicineID: "vaccine-dog" });
  approve(engine, owner, "proposeMedicineOrder", { medicineID: "vaccine-dog", quantity: 20 });
  expect(() => receive({})).toThrow("fill this in");
  expect(() => receive({ lot: "CH-2291", expires: "2028-01-31" })).toThrow("was withdrawn");
  receive({ quantity: 15, lot: "CH-3000", expires: "2028-01-31" });
  expect(() => receive({ quantity: 5, lot: "ch-3000", expires: "2029-01-31" })).toThrow("another expiry date");
  receive({ quantity: 5, lot: "ch-3000", expires: "2028-01-31" });
  expect(rows(engine.data(), "medicines").filter((entry) => entry.lot === "CH-3000")).toMatchObject([{ left: 20 }]);
});

it("never rewrites a reply that already left", () => {
  const business = businessOf("orbit");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  approve(engine, owner, "draftReply", { ticketID: "ticket-1", reply: "Use a cable to record, then Bluetooth to listen." }, { outcome: "draft" });
  approve(engine, owner, "sendReply", { ticketID: "ticket-1" });
  expect(() => engine.propose("draftReply", { ticketID: "ticket-1", reply: "Another answer, longer than twenty." }, owner)).toThrow("already closed");
});

it("refuses an answer that is too long instead of cutting an allergy off", () => {
  const engine = engineOf(businessOf("noces"));
  const diet = `${"No pork, please. ".repeat(24)}Severe peanut allergy.`;
  expect(() => request(engine, "sendAnswer", { names: "Ana Prats", coming: true, diet, message: "" })).toThrow("Allergy or diet: 400 characters at most");
  request(engine, "sendAnswer", { names: "Ana Prats", coming: true, diet: diet.slice(-300), message: "" });
  expect(rows(engine.data(), "requests").find((entry) => entry.names === "Ana Prats")?.diet).toMatch(/Severe peanut allergy\.$/);
});

it("never announces a product at a price that changed", () => {
  const business = businessOf("f8");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  approve(engine, owner, "proposeStockChange", { productID: "norr-50-f12", stock: 5, reason: "Delivery" });
  approve(engine, owner, "draftRestockMessage", { productID: "norr-50-f12", message: "The Norr is back at €1,290." }, { outcome: "draft" });
  const card = engine.propose("sendMessage", { messageID: rows(engine.data(), "messages")[0]?.recordID }, owner);
  approve(engine, owner, "proposePriceChange", { productID: "norr-50-f12", price: 1490 });
  expect(engine.apply(card.proposalID, {}, owner).state).toBe("stale");
  expect(rows(engine.data(), "outbox")).toHaveLength(0);
});

it("opens the work again when its message is dismissed, and says what really left", async () => {
  const business = businessOf("orbit");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no mailbox")));
  approve(engine, owner, "draftReply", { ticketID: "ticket-1", reply: "Use a cable to record, then Bluetooth to listen." }, { outcome: "draft" });
  approve(engine, owner, "sendReply", { ticketID: "ticket-1" });
  await createPostman(engine, { name: "orbit", address: "help@orbit.example" }, "http://mailbox.example")();
  expect(JSON.stringify(engine.office(owner).views)).toContain("The e-mail did not leave");
  approve(engine, owner, "dropMessage", { messageID: rows(engine.data(), "outbox")[0]?.recordID });
  expect(rows(engine.data(), "tickets").find((ticket) => ticket.recordID === "ticket-1")?.state).toBe("open");
  vi.unstubAllGlobals();
});

it("counts every lot of a medicine before it says that the stock is low", () => {
  const business = businessOf("vet");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  approve(engine, owner, "proposeWithdrawal", { medicineID: "vaccine-dog" });
  const low = () => engine.office(owner).attention.some((item) => item.key === "out-vaccine-dog" && item.tone === "urgent");
  expect(low()).toBe(true);
  approve(engine, owner, "proposeMedicineOrder", { medicineID: "vaccine-dog", quantity: 44 });
  approve(engine, owner, "receiveMedicine", { medicineID: "vaccine-dog" }, { lot: "CH-7171", expires: "2028-01-31" });
  expect(low()).toBe(false);
});

it("replaces a request when the same browser changes its mind, and moves the appointment once it is booked", () => {
  const business = businessOf("bob");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const days = (engine.publicRead("readFreeSlots", { serviceID: "bob" }) as { days: { date: string; starts: string[] }[] }).days.filter((day) => day.starts.length > 1);
  const [first, second, third] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const ask = (requestID: string, day: number, previousID?: string) => engine.publicRequest({ requestID, previousID, tool: "requestAppointment", arguments: { serviceID: "bob", name: "Zoé", date: days[day]?.date, start: days[day]?.starts[0], message: "", replaces: true }, contact: "zoe@mail.example" });
  const mine = () => rows(engine.data(), "requests").filter((entry) => entry.contact === "zoe@mail.example" && entry.state === "open");
  ask(first, 0);
  ask(second, 1, first);
  expect(mine()).toHaveLength(1);
  expect(mine()[0]).toMatchObject({ recordID: second, date: days[1]?.date });
  approve(engine, owner, "proposeAppointment", { requestID: second });
  ask(third, 2, second);
  approve(engine, owner, "proposeAppointment", { requestID: third });
  const booked = () => rows(engine.data(), "appointments").filter((entry) => entry.contact === "zoe@mail.example" && entry.state === "booked");
  expect(booked()).toMatchObject([{ date: days[2]?.date }]);
  engine.publicRequest({ requestID: crypto.randomUUID(), previousID: third, tool: "cancelAppointment", arguments: {}, contact: "" });
  expect(booked()).toHaveLength(0);
  expect(engine.office(owner).log[0]?.title).toContain("Zoé cancelled on the site");
});

it("asks about a first colour, and offers nothing before the skin test", () => {
  const engine = engineOf(businessOf("bob"));
  const days = (engine.publicRead("readFreeSlots", { serviceID: "balayage" }) as { days: { date: string; starts: string[] }[] }).days.filter((day) => day.starts.length > 0);
  const card = (args: Arguments) => engine.publicCard("requestAppointment", { serviceID: "balayage", date: days[0]?.date, start: days[0]?.starts[0], name: "Zoé", message: "", ...args });
  expect(() => card({})).toThrow("Ask the person first");
  expect(() => card({ firstTime: "yes", date: rowsOfTomorrow() })).toThrow("first possible day");
});

it("declines a request with a message, in the language of the visitor", () => {
  const business = businessOf("bob");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const day = (engine.publicRead("readFreeSlots", { serviceID: "bob" }) as { days: { date: string; starts: string[] }[] }).days.find((entry) => entry.starts.length > 0);
  const requestID = crypto.randomUUID();
  engine.publicRequest({ requestID, tool: "requestAppointment", arguments: { serviceID: "bob", name: "Zoé", date: day?.date, start: day?.starts[0], message: "" }, contact: "zoe@mail.example", locale: "fr" });
  const card = engine.propose("proposeAppointment", { requestID }, owner);
  expect(card.title).toContain("Zoé: The bob");
  expect(card.note).not.toContain("zoe@");
  approve(engine, owner, "declineRequest", { requestID });
  expect(rows(engine.data(), "requests").find((entry) => entry.recordID === requestID)?.state).toBe("declined");
  expect(rows(engine.data(), "outbox")[0]?.body).toContain("Bonjour Zoé,");
});

it("sends or keeps, as the person chose, and never guesses", () => {
  const business = businessOf("orbit");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const reply = (ticketID: string) => engine.propose("draftReply", { ticketID, reply: "Use a cable to record, then Bluetooth to listen." }, owner).proposalID;
  expect(() => engine.apply(reply("ticket-1"), {}, owner)).toThrow("Choose one: Approve and send, Keep as a draft");
  engine.apply(reply("ticket-1"), { outcome: "send" }, owner);
  expect(rows(engine.data(), "outbox")).toHaveLength(1);
  engine.apply(reply("ticket-2"), { outcome: "draft" }, owner);
  engine.apply(reply("ticket-3"), { outcome: "draft" }, owner);
  approve(engine, owner, "sendReplies", {});
  expect(rows(engine.data(), "outbox")).toHaveLength(3);
});

it("carries the mount from the page to the order, on one stock", () => {
  const engine = engineOf(businessOf("f8"));
  const line = (mount: string, quantity: number) => ({ productID: "halden-28-f2", mount, quantity, price: 620 });
  const order = (items: object[], total: number) => ({ requestID: crypto.randomUUID(), tool: "placeOrder", arguments: { items, total, name: "Camille", address: "Lyon" }, contact: "camille@mail.example" });
  expect(() => engine.publicRequest(order([line("", 1)], 620))).toThrow("Choose the mount of the Halden 28 mm f/2: Sony E, Fujifilm X, L");
  expect(() => engine.publicRequest(order([line("Fujifilm X", 3), line("L", 2)], 3100))).toThrow("Only 4");
  engine.publicRequest(order([line("Fujifilm X", 1), line("L", 1)], 1240));
  expect(rows(engine.data(), "sales")[0]?.title).toBe("1 × Halden 28 mm f/2 (Fujifilm X), 1 × Halden 28 mm f/2 (L)");
  expect(rows(engine.data(), "products").find((item) => item.recordID === "halden-28-f2")?.stock).toBe(2);
});

it("tells people when a product comes back, without saying that it is back, and keeps them on the list", () => {
  const business = businessOf("f8");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const draft = () => engine.propose("draftRestockMessage", { productID: "norr-50-f12", message: "The Norr comes back around 1 January." }, owner);
  expect(draft().outcomes.map((entry) => entry.key)).toEqual(["draft"]);
  approve(engine, owner, "proposePurchaseOrder", { productID: "norr-50-f12", quantity: 12, expected: "2027-01-04" });
  engine.apply(draft().proposalID, { outcome: "send" }, owner);
  expect(rows(engine.data(), "outbox")).toHaveLength(8);
  expect(rows(engine.data(), "outbox")[0]).toMatchObject({ subject: "News about the Norr 50 mm f/1.2" });
  expect(rows(engine.data(), "requests").filter((request) => request.kind === "restock" && request.state === "open")).toHaveLength(8);
});

it("makes crossing out a raised price a deliberate choice", () => {
  const business = businessOf("f8");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const sale = () => engine.propose("proposeSale", { productID: "norr-50-f12", salePrice: 1000, regularPrice: 1400 }, owner);
  expect(sale().outcomes.map((entry) => entry.label)).toEqual(["Start the sale, regular price €1,290", "Start it with my regular price anyway"]);
  const applied = engine.apply(sale().proposalID, { outcome: "lawful" }, owner);
  expect(applied.fields.find((field) => field.name === "regularPrice")?.value).toBe("1290");
  expect(engine.office(owner).log[0]?.changes.map((change) => change.label)).toEqual(["Sale price"]);
  expect(rows(engine.data(), "products").find((item) => item.recordID === "norr-50-f12")).toMatchObject({ regular: 1290, sale: 1000 });
  const again = sale();
  expect(again.outcomes.map((entry) => entry.key)).toEqual(["asIs"]);
  expect(engine.apply(again.proposalID, {}, owner).state).toBe("applied");
  expect(rows(engine.data(), "products").find((item) => item.recordID === "norr-50-f12")).toMatchObject({ regular: 1400, sale: 1000 });
});

it("shows who may do what a role cannot, and prepares a card again when the data changed", () => {
  const business = businessOf("vet");
  const engine = engineOf(business);
  const [doctor, desk] = business.staff as [StaffMember, StaffMember];
  expect(JSON.stringify(engine.office(desk).views)).toContain("Only Dr Claire Lemoine can do this.");
  expect(JSON.stringify(engine.office(doctor).views)).not.toContain("can do this.");
  const card = engine.propose("proposeMedicineOrder", { medicineID: "microchips", quantity: 20 }, doctor);
  approve(engine, doctor, "proposeMedicineOrder", { medicineID: "microchips", quantity: 5 });
  expect(engine.apply(card.proposalID, {}, doctor).state).toBe("replaced");
  expect(engine.apply(engine.again(card.proposalID, doctor).proposalID, {}, doctor).state).toBe("applied");
});

it("records the shuttle and the diet of everyone in one answer", () => {
  const business = businessOf("noces");
  const engine = engineOf(business);
  request(engine, "sendAnswer", { names: "Odette Marsan", companions: "Georges Marsan", coming: true, diet: "Odette: severe nut allergy. Georges: gluten free", arrival: "Navette de 15h30", message: "" });
  const answer = rows(engine.data(), "requests").find((entry) => entry.names === "Odette Marsan");
  approve(engine, ownerOf(business), "proposeAnswer", { requestID: answer?.recordID ?? "" }, { diet: "severe nut allergy", companionDiet0: "gluten free" });
  const guest = (name: string) => rows(engine.data(), "guests").find((entry) => entry.name === name);
  expect(guest("Odette Marsan")).toMatchObject({ answer: "yes", diet: "severe nut allergy", shuttle: "15:30" });
  expect(guest("Georges Marsan")).toMatchObject({ answer: "yes", diet: "gluten free", shuttle: "15:30" });
});

it("says how many families hear by e-mail and who has to be called, and keeps the call on the list of today", () => {
  const business = businessOf("vet");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const card = engine.propose("draftReminders", {}, owner);
  expect(card.note).toContain("4 e-mails, 1 call to make (Biscuit)");
  expect(engine.apply(card.proposalID, { outcome: "send" }, owner).summary).toBe("Vaccine reminders: 4 e-mails, 1 call to make (Biscuit)");
  expect(engine.office(owner).attention.find((item) => item.key === "calls")?.title).toBe("One call to make");
});

it("offers a new appointment with the person and on the day of the column", () => {
  const business = businessOf("bob");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const calendar = engine.office(owner).views.find((view) => view.kind === "calendar");
  if (calendar?.kind !== "calendar") {
    throw new Error("No calendar");
  }
  const day = calendar.days.slice(1).find((entry) => entry.columns.length > 1);
  for (const column of calendar.days.flatMap((entry) => entry.columns)) {
    expect(engine.propose(column.add.tool, column.add.arguments, owner).state).toBe("waiting");
  }
  for (const column of day?.columns ?? []) {
    expect(String(column.add.arguments.date) >= (day?.date ?? "")).toBe(true);
  }
  expect(new Set(day?.columns.map((column) => column.add.arguments.personID)).size).toBe(day?.columns.length);
});

it("offers Undo only while nothing newer would be lost", () => {
  const business = businessOf("f8");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  approve(engine, owner, "proposePriceChange", { productID: "halden-28-f2", price: 640 });
  expect(engine.office(owner).log[0]?.undoable).toBe(true);
  approve(engine, owner, "proposePriceChange", { productID: "halden-28-f2", price: 650 });
  expect(engine.office(owner).log.map((entry) => entry.undoable).slice(0, 2)).toEqual([true, false]);
});

it("prepares only a move that can be approved, and says when it is free", () => {
  vi.useFakeTimers({ now: new Date("2026-12-23T10:00:00"), toFake: ["Date"] });
  const business = businessOf("bob");
  const engine = engineOf(business);
  const booked = rows(engine.data(), "appointments") as unknown as { recordID: string; date: string; start: string; personID: string }[];
  const tomorrow = daysAfter(new Date(), 1);
  const later = booked.filter((entry) => entry.date > tomorrow);
  const first = later[0];
  const other = later.find((entry) => entry.date === first?.date && entry.personID !== first.personID);
  expect(() => engine.propose("proposeMove", { appointmentID: first?.recordID, personID: other?.personID, start: other?.start }, ownerOf(business))).toThrow("is not free");
  vi.useRealTimers();
});

it("is closed on holidays, on the site and in the calendar", () => {
  vi.useFakeTimers({ now: new Date("2026-12-23T10:00:00"), toFake: ["Date"] });
  const engine = engineOf(businessOf("vet"));
  const { days } = engine.publicRead("readFreeSlots", { serviceID: "consultation" }) as { days: { date: string; closed: boolean; starts: string[] }[] };
  vi.useRealTimers();
  expect(days.find((day) => day.date === "2026-12-25")).toMatchObject({ closed: true, starts: [] });
  expect(rows(engine.data(), "appointments").some((entry) => (entry as unknown as { date: string }).date === "2026-12-25")).toBe(false);
});

it("gives each person their own diet from one text", () => {
  const business = businessOf("noces");
  const engine = engineOf(business);
  request(engine, "sendAnswer", { names: "Odette Marsan", companions: "Henri Marsan, Lise Marsan", coming: true, diet: "I have a very severe allergy to nuts, even traces, and Henri does not eat pork", arrival: "", message: "" });
  const answer = rows(engine.data(), "requests").find((entry) => entry.names === "Odette Marsan");
  const card = engine.propose("proposeAnswer", { requestID: answer?.recordID ?? "" }, ownerOf(business));
  const value = (name: string) => card.fields.find((field) => field.name === name)?.value;
  expect(value("diet")).toBe("I have a very severe allergy to nuts, even traces");
  expect(value("companionDiet0")).toBe("Henri does not eat pork");
  expect(value("companionDiet1")).toBe("none");
  expect(card.note).toContain("Check who has which diet");
});

it("keeps the requests of one topic together once an article answers them", () => {
  const business = businessOf("orbit");
  const engine = engineOf(business);
  const before = engine.office(ownerOf(business)).attention.length;
  approve(engine, ownerOf(business), "draftArticle", { title: "Bluetooth adds a delay", short: "Use a cable", body: "Bluetooth always adds a delay. Use a cable to record.", ticketIDs: ["ticket-1", "ticket-2", "ticket-3", "ticket-4"] }, { outcome: "publish" });
  const { attention } = engine.office(ownerOf(business));
  expect(attention.length).toBeLessThanOrEqual(before);
  expect(attention.some((entry) => entry.title.startsWith("4 replies to write"))).toBe(true);
});

it("counts the last day to act the way the law does", () => {
  const last = (letter: LawLetter, receivedOn: string) => countFrom(letter, receivedOn, "2027-06-01").lastDay;
  expect(last("dismissal", "2026-06-15")).toBe("2027-06-15");
  expect(last("judgment", "2027-01-31")).toBe("2027-03-01");
  expect(last("judgment", "2026-04-08")).toBe("2026-05-11");
  expect(last("homePurchase", "2026-12-15")).toBe("2026-12-28");
  expect(last("death", "2026-08-31")).toBe("2027-02-28");
  expect(countFrom("judgment", "2026-11-10", "2026-12-24")).toMatchObject({ daysLeft: -14, passed: true });
  expect(() => countFrom("judgment", "2026-12-25", "2026-12-24")).toThrow("still to come");
  expect(() => countFrom("judgment", "last week")).toThrow("Give the day as");
});

it("never confirms someone who is against a client, and never says why to them", () => {
  const business = businessOf("law");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  expect(() => engine.propose("proposeAppointment", { requestID: "request-2" }, owner)).toThrow("Boulangerie Amsel is the client in");
  const card = engine.propose("declineRequest", { requestID: "request-2" }, owner);
  expect(String(card.fields[0]?.value)).toContain("We cannot take your case");
  expect(JSON.stringify(card.fields)).not.toMatch(/Amsel|conflict/i);
  engine.apply(card.proposalID, {}, owner);
  expect(engine.office(owner).attention.some((entry) => entry.title.startsWith("Conflict"))).toBe(false);
  expect(conflictOf(engine.data(), "Dorian Petit", "")).toMatchObject({ blocks: expect.stringContaining("other side") as string });
  expect(conflictOf(engine.data(), "Nadia Carpentier", "Orcéa")).toMatchObject({ blocks: "", near: "" });
  expect(conflictOf(engine.data(), "Nadia Ortiz", "Marc Carpentier")).toMatchObject({ blocks: "", near: expect.stringContaining("Inès Carpentier") as string });
});

it("takes a request from the site to an open matter, with its last day", () => {
  const business = businessOf("law");
  const engine = engineOf(business);
  const owner = ownerOf(business);
  const free = engine.publicRead("readFreeSlots", { serviceID: "firstMeeting" }) as { days: { date: string; starts: string[] }[] };
  const day = free.days.find((entry) => entry.starts.length > 0);
  const asked = { serviceID: "firstMeeting", date: day?.date, start: day?.starts[0], name: "Léa Marchal", message: "", area: "home" };
  const card = engine.publicCard("requestAppointment", asked, { locale: "fr" });
  expect(card.rows.find((row) => row.name === "otherSide")).toMatchObject({ editable: true, value: "" });
  request(engine, "requestAppointment", { ...asked, letter: "homePurchase", receivedOn: daysAfter(new Date(), -2), otherSide: "Immo Rhône" });
  const { recordID = "" } = rows(engine.data(), "requests").find((entry) => entry.name === "Léa Marchal") ?? {};
  expect(JSON.stringify(engine.office(owner).views)).toContain("Last day to act");
  expect(() => engine.propose("openMatter", { requestID: recordID }, owner)).toThrow("Confirm the meeting");
  approve(engine, owner, "proposeAppointment", { requestID: recordID });
  approve(engine, owner, "openMatter", { requestID: recordID });
  expect(rows(engine.data(), "matters").find((entry) => entry.client === "Léa Marchal")).toMatchObject({ otherSide: "Immo Rhône", lawyer: "ferrand", state: "open" });
});

it("bills every hour of a matter once, and lets the paralegal bill nothing", () => {
  const business = businessOf("law");
  const engine = engineOf(business);
  const [owner, , paralegal] = business.staff as [StaffMember, StaffMember, StaffMember];
  const [matter] = rows(engine.data(), "matters");
  const args = { matterID: matter?.recordID };
  expect(() => engine.propose("proposeInvoice", args, paralegal)).toThrow("Ask Élodie Ferrand");
  expect(() => engine.propose("closeMatter", args, owner)).toThrow("a deadline and hours to bill");
  const invoice = approve(engine, owner, "proposeInvoice", args);
  expect(invoice.summary).toContain("€567.00");
  expect(JSON.stringify(rows(engine.data(), "outbox"))).toContain("VAT 20%: €94.50");
  expect(() => engine.propose("proposeInvoice", args, owner)).toThrow("no hours to bill");
  const others = rows(engine.data(), "matters").slice(1, 3).map((entry) => engine.propose("proposeInvoice", { matterID: entry.recordID }, owner));
  expect(others.map((card) => card.title).join()).not.toMatch(/\d{4}-\d{3}/);
  others.forEach((card) => engine.apply(card.proposalID, {}, owner));
  const numbers = rows(engine.data(), "invoices").map((entry) => entry.recordID);
  expect(new Set(numbers).size).toBe(numbers.length);
});
