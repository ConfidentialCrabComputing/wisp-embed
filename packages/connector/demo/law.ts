import type { Attention } from "../src/contract.js";
import type { BoardView, TableView, ViewAction } from "../src/office/view.js";
import { lawAreas, lawFirmPack, lawLetters } from "../src/packs/lawFirm.js";
import type { LawArea } from "../src/packs/lawFirm.js";
import { BusinessRefusal, daysAfter, isoDate, rows, spokenDate, text, written } from "../node/business.js";
import type { Arguments, Business, Collections, PreparedChange } from "../node/business.js";
import { createAppointments, requestsOf } from "./appointments.js";
import type { AppointmentRequest, Appointments } from "./appointments.js";
import { lawChanges, lawyers, readyToOpen } from "./lawChanges.js";
import { countFrom, isLetter } from "./lawLimits.js";
import { conflictOf, daysUntil, deadlinesOf, deadlineTone, euros, firmName, hoursText, inDays, intakeOf, matterOf, matters, missingFrom, namesLike, openMatters, seedMatters, shortDay, unbilledOf, unpaid, worth } from "./lawMatters.js";
import type { Invoice, Matter, MatterDocument } from "./lawMatters.js";

export const lawCalendar: Appointments = createAppointments({
  business: firmName,
  closed: "The firm is closed.",
  hours: { 1: [9, 18.5], 2: [9, 18.5], 3: [9, 18.5], 4: [9, 18.5], 5: [9, 17] },
  people: [
    { personID: "ferrand", name: "Élodie Ferrand", weekdays: [1, 2, 3, 5] },
    { personID: "adeyemi", name: "Tunde Adeyemi", weekdays: [1, 2, 4, 5] },
  ],
  services: [
    { serviceID: "firstMeeting", name: "First meeting", minutes: 60, price: "€120" },
    { serviceID: "phoneCall", name: "Phone call", minutes: 15, price: "free" },
  ],
});

const rowTexts = {
  en: { area: "About", areas: { ...lawAreas } as Record<LawArea, string>, letter: "Counts from", otherSide: "The other side, if any" },
  fr: { area: "Domaine", areas: { work: "Travail", home: "Logement", family: "Famille", estates: "Succession" } as Record<LawArea, string>, letter: "Compté depuis", otherSide: "Partie adverse, s’il y en a une" },
};
const lawyerName = (lawyer: string) => lawyers.find((entry) => entry.value === lawyer)?.label ?? lawyer;
const isArea = (value: unknown): value is LawArea => typeof value === "string" && Object.hasOwn(lawAreas, value);
const letterLine = (letter: string, receivedOn: string) => {
  if (!isLetter(letter) || receivedOn === "") {
    return "";
  }
  return `${lawLetters[letter]}, ${spokenDate(receivedOn, { day: "numeric", month: "long", year: "numeric" })}`;
};
const conflictFor = (data: Collections, request: AppointmentRequest) => conflictOf(data, request.name, intakeOf(data, request.recordID)?.otherSide ?? "");

/** What the firm knows of a request beside its hour: the area, the other side, the last day to act and the conflict check. */
function aboutIntake(data: Collections, request: AppointmentRequest): { label: string; value: string }[] {
  const intake = intakeOf(data, request.recordID);
  const { blocks, near } = conflictFor(data, request);
  let check = "No client and no matter has these names.";
  if (blocks !== "") {
    check = blocks;
  } else if (near !== "") {
    check = `A name looks alike, check it: ${near}`;
  } else if (!intake?.otherSide) {
    check = "They named nobody. Ask before you hear the story.";
  }
  const found = [{ label: "Area", value: lawAreas[intake?.area ?? "work"] }, { label: "Other side", value: intake?.otherSide ?? "" }, { label: "Conflict check", value: check }];
  if (intake && isLetter(intake.letter) && intake.receivedOn !== "") {
    const count = countFrom(intake.letter, intake.receivedOn);
    found.push({ label: "Last day to act", value: `${count.lastDayText}, ${inDays(count.lastDay)}` });
  }
  return found.filter((entry) => entry.value !== "");
}

function seed(today: Date): Collections {
  const data: Collections = {
    ...seedMatters(today),
    appointments: lawCalendar.seedAppointments(today, ["Inès Carpentier", "Thomas Ravel", "Maëlle Quintin", "Lucie Grenier", "Paul Amsel", "Hugo Blanchet"]).filter((_, index) => index % 3 === 0),
    drafts: [],
    outbox: [],
    requests: [],
    intakes: [
      { recordID: "request-1", version: 1, area: "work", otherSide: "Orcéa Transport", letter: "dismissal", receivedOn: daysAfter(today, -20), state: "new" },
      { recordID: "request-2", version: 1, area: "work", otherSide: "Amsel bakery", letter: "", receivedOn: "", state: "new" },
    ],
  };
  const days = lawCalendar.freeSlots(data, "firstMeeting", 14).filter((day) => day.slots.length > 3);
  const slot = (skip: number) => ({ date: days[skip]?.date ?? daysAfter(today, 3), start: days[skip]?.slots[2]?.start ?? "10:00" });
  const plain = { version: 1, serviceID: "firstMeeting", locale: "en", firstTime: "", before: "", moves: "", at: isoDate(today), state: "open" };
  data.requests = [
    { recordID: "request-1", ...plain, ...slot(0), name: "Salomé Vidal", message: "Contesting a dismissal.", contact: "salome.vidal@mail.example" },
    { recordID: "request-2", ...plain, ...slot(1), name: "Yanis Morel", message: "Unpaid overtime.", contact: "06 39 98 64 02" },
  ];
  return data;
}

function counted(count: number, one: string, many: string): string {
  if (count === 1) {
    return `1 ${one}`;
  }
  return `${count} ${many}`;
}

function attention(data: Collections): Attention[] {
  const found: Attention[] = [];
  for (const deadline of deadlinesOf(data).filter((entry) => daysUntil(entry.date) <= 30)) {
    const { client } = matterOf(data, deadline.matterID);
    found.push({ key: deadline.recordID, view: "deadlines", tone: deadlineTone(deadline.date), title: `${deadline.title}, ${inDays(deadline.date)}`, detail: `${client}, ${deadline.matterID}. Last day: ${shortDay(deadline.date)}.`, question: `What is still missing for ${client} before ${shortDay(deadline.date)}?` });
  }
  const blocked = requestsOf(data).filter((request) => conflictFor(data, request).blocks !== "");
  for (const request of blocked) {
    found.push({ key: `conflict-${request.recordID}`, view: "requests", tone: "urgent", title: `Conflict of interest: ${request.name}`, detail: `${conflictFor(data, request).blocks}. Decline without saying why.`, question: `Prepare the refusal of ${request.name}, without the reason.` });
  }
  const [requests, ...told] = lawCalendar.attention({ ...data, requests: rows<AppointmentRequest>(data, "requests").filter((request) => !blocked.includes(request)) });
  found.push(...[requests, ...told].filter((entry) => entry !== undefined));
  for (const request of readyToOpen(data)) {
    found.push({ key: `open-${request.recordID}`, view: "requests", tone: "plain", title: `${request.name}: open a matter?`, detail: "The first meeting is confirmed.", question: `Prepare opening the matter of ${request.name}.` });
  }
  const waiting = openMatters(data).filter((matter) => missingFrom(data, matter.recordID).some((entry) => entry.state === "missing"));
  if (waiting.length > 0) {
    found.push({ key: "documents", view: "documents", tone: "warning", title: `${counted(waiting.length, "client has", "clients have")} documents to send`, detail: waiting.map((matter) => `${matter.client}: ${missingFrom(data, matter.recordID).filter((entry) => entry.state === "missing").length}`).join(" · "), question: "Ask the clients for the documents that nobody asked for yet." });
  }
  const late = unpaid(data).filter((invoice) => daysUntil(invoice.dueOn) < 0 && invoice.remindedOn === "");
  if (late.length > 0) {
    found.push({ key: "late", view: "billing", tone: "warning", title: `${counted(late.length, "invoice is", "invoices are")} late`, detail: late.map((invoice) => `${matterOf(data, invoice.matterID).client}, ${euros(invoice.total)}`).join(" · "), question: "Prepare the reminders for the late invoices." });
  }
  const billable = openMatters(data).filter((matter) => unbilledOf(data, matter.recordID).length > 0);
  if (billable.length > 0) {
    const minutes = billable.flatMap((matter) => unbilledOf(data, matter.recordID)).reduce((sum, entry) => sum + entry.minutes, 0);
    found.push({ key: "billing", view: "billing", tone: "plain", title: `${hoursText(minutes)} not billed`, detail: billable.map((matter) => matter.client).join(", "), question: "Prepare the invoices." });
  }
  const order = { urgent: 0, warning: 1, good: 2, plain: 3 };
  return found.sort((left, right) => order[left.tone] - order[right.tone]);
}

function requestsView(data: Collections): BoardView {
  const view = lawCalendar.requestsView(data);
  const [toConfirm, ...others] = view.lanes;
  const cards = toConfirm?.cards.map((card) => {
    const request = requestsOf(data).find((entry) => entry.recordID === card.recordID);
    if (!request) {
      return card;
    }
    const body = [card.body, ...aboutIntake(data, request).map((entry) => `${entry.label}: ${entry.value}`)].join("\n");
    if (conflictFor(data, request).blocks === "") {
      return { ...card, body };
    }
    return { ...card, body, tone: "urgent" as const, actions: card.actions.filter((action) => action.tool === "declineRequest") };
  });
  const ready = readyToOpen(data).map((request) => ({ recordID: request.recordID, title: request.name, body: aboutIntake(data, request).map((entry) => `${entry.label}: ${entry.value}`).join("\n"), meta: request.contact, actions: [{ label: "Open a matter", tool: "openMatter", arguments: { requestID: request.recordID } }] }));
  return { ...view, intro: "What visitors confirmed on the site. The names are checked before the first meeting.", lanes: [{ label: "To confirm", empty: "No request is waiting.", ...toConfirm, cards: cards ?? [] }, { label: "Meeting confirmed", empty: "No matter to open.", cards: ready }, ...others] };
}

function matterActions(data: Collections, matter: Matter): ViewAction[] {
  const args = { matterID: matter.recordID };
  const actions: ViewAction[] = [{ label: "Add time", tool: "proposeTime", arguments: args }, { label: "Add a deadline", tool: "proposeDeadline", arguments: args }, { label: "Write to the client", tool: "draftClientMessage", arguments: args }];
  const isFinished = deadlinesOf(data, matter.recordID).length + unbilledOf(data, matter.recordID).length + unpaid(data, matter.recordID).length === 0;
  if (isFinished) {
    actions.push({ label: "Close the matter", tool: "closeMatter", arguments: args });
  }
  return actions;
}

function mattersView(data: Collections): TableView {
  return {
    kind: "table",
    key: "matters",
    label: "Matters",
    intro: "The open matters, and what each one is waiting for.",
    columns: ["Client", "Area", "Next deadline", "Documents", "Not billed"],
    empty: "No open matter.",
    rows: openMatters(data).map((matter) => {
      const [next] = deadlinesOf(data, matter.recordID);
      const missing = missingFrom(data, matter.recordID).length;
      const minutes = unbilledOf(data, matter.recordID).reduce((sum, entry) => sum + entry.minutes, 0);
      const against = [matter.recordID, matter.otherSide && `against ${matter.otherSide}`].filter(Boolean).join(", ");
      const due = (next && { text: shortDay(next.date), detail: next.title, tone: deadlineTone(next.date) }) ?? { text: "—" };
      let documents = "All here";
      if (missing > 0) {
        documents = `${missing} missing`;
      }
      return { recordID: matter.recordID, cells: [{ text: matter.client, detail: against }, { text: lawAreas[matter.area], detail: lawyerName(matter.lawyer) }, due, { text: documents }, { text: (minutes > 0 && hoursText(minutes)) || "—" }], actions: matterActions(data, matter) };
    }),
  };
}

function deadlinesView(data: Collections): TableView {
  return {
    kind: "table",
    key: "deadlines",
    label: "Deadlines",
    intro: "The closest first. A deadline leaves the list only when someone says that it was filed.",
    columns: ["Last day", "What", "Client"],
    empty: "Nothing is due.",
    rows: deadlinesOf(data).map((deadline) => {
      const matter = matterOf(data, deadline.matterID);
      return { recordID: deadline.recordID, cells: [{ text: shortDay(deadline.date), detail: inDays(deadline.date), tone: deadlineTone(deadline.date) }, { text: deadline.title, detail: deadline.rule }, { text: matter.client, detail: `${matter.recordID}, ${lawyerName(matter.lawyer)}` }], actions: [{ label: "It is done", tool: "completeDeadline", arguments: { deadlineID: deadline.recordID } }] };
    }),
  };
}

function documentsView(data: Collections): BoardView {
  const missing = rows<MatterDocument>(data, "documents").filter((entry) => entry.state !== "received");
  return {
    kind: "board",
    key: "documents",
    label: "Documents",
    intro: "What clients still have to send, client by client.",
    lanes: openMatters(data)
      .filter((matter) => missing.some((entry) => entry.matterID === matter.recordID))
      .map((matter) => {
        const ask = (label: string): ViewAction => ({ label, tool: "askDocuments", arguments: { matterID: matter.recordID } });
        const list = missing.filter((entry) => entry.matterID === matter.recordID);
        return { label: matter.client, empty: "", actions: [ask("Ask for all of them")], cards: list.map((entry) => {
            let body = "Nobody asked for it yet.";
            if (entry.askedOn !== "") {
              body = `Asked on ${shortDay(entry.askedOn)}.`;
            }
            const actions: ViewAction[] = [{ label: "It came in", tool: "receiveDocument", arguments: { documentID: entry.recordID } }];
            if (list.length === 1) {
              actions.push(ask("Ask for it"));
            }
            return { recordID: entry.recordID, title: entry.name, body, meta: matter.recordID, actions };
          }) };
      }),
  };
}

function billingView(data: Collections): TableView {
  const toBill = openMatters(data).filter((matter) => unbilledOf(data, matter.recordID).length > 0);
  const invoices = [...rows<Invoice>(data, "invoices")].sort((left, right) => right.recordID.localeCompare(left.recordID));
  return {
    kind: "table",
    key: "billing",
    label: "Billing",
    intro: "The hours that no invoice has yet, then the invoices.",
    columns: ["Client", "Amount", "State"],
    empty: "Nothing to bill.",
    rows: [
      ...toBill.map((matter) => {
        const entries = unbilledOf(data, matter.recordID);
        const minutes = entries.reduce((sum, entry) => sum + entry.minutes, 0);
        return { recordID: `bill-${matter.recordID}`, cells: [{ text: matter.client, detail: matter.recordID }, { text: euros(entries.reduce((sum, entry) => sum + worth(entry), 0)), detail: `${hoursText(minutes)}, before VAT` }, { text: "Not billed", tone: "warning" as const }], actions: [{ label: "Prepare the invoice", tool: "proposeInvoice", arguments: { matterID: matter.recordID } }] };
      }),
      ...invoices.map((invoice) => {
        const args = { invoiceID: invoice.recordID };
        let state: TableView["rows"][number]["cells"][number] = { text: "Paid", tone: "good" };
        let actions: ViewAction[] = [];
        if (invoice.state === "sent") {
          state = { text: `Due ${inDays(invoice.dueOn)}`, detail: (invoice.remindedOn && `Reminded on ${shortDay(invoice.remindedOn)}`) || `Sent on ${shortDay(invoice.sentOn)}` };
          actions = [{ label: "Mark as paid", tool: "markPaid", arguments: args }, { label: "Remind", tool: "remindInvoice", arguments: args }];
          if (daysUntil(invoice.dueOn) < 0) {
            state = { ...state, text: inDays(invoice.dueOn), tone: "urgent" };
          }
        }
        return { recordID: invoice.recordID, cells: [{ text: matterOf(data, invoice.matterID).client, detail: `Invoice ${invoice.recordID}` }, { text: euros(invoice.total), detail: "VAT included" }, state], actions };
      }),
    ],
  };
}

function matterFacts(data: Collections, matter: Matter) {
  return {
    matterID: matter.recordID,
    client: matter.client,
    otherSide: matter.otherSide,
    area: lawAreas[matter.area],
    lawyer: lawyerName(matter.lawyer),
    openedOn: matter.openedOn,
    deadlines: deadlinesOf(data, matter.recordID).map((deadline) => ({ deadlineID: deadline.recordID, what: deadline.title, lastDay: deadline.date, daysLeft: daysUntil(deadline.date) })),
    missingDocuments: missingFrom(data, matter.recordID).map((entry) => ({ documentID: entry.recordID, name: entry.name, askedOn: entry.askedOn || null })),
    notBilled: { minutes: unbilledOf(data, matter.recordID).reduce((sum, entry) => sum + entry.minutes, 0), beforeVAT: euros(unbilledOf(data, matter.recordID).reduce((sum, entry) => sum + worth(entry), 0)) },
    unpaidInvoices: unpaid(data, matter.recordID).map((invoice) => ({ invoiceID: invoice.recordID, amount: euros(invoice.total), dueOn: invoice.dueOn, daysLate: Math.max(0, -daysUntil(invoice.dueOn)), remindedOn: invoice.remindedOn || null })),
  };
}

/** The request behind the arguments of a change of the calendar. */
function requestIn(data: Collections, args: Arguments): AppointmentRequest | undefined {
  return rows<AppointmentRequest>(data, "requests").find((entry) => entry.recordID === text(args, "requestID"));
}

function intakeWrite(data: Collections, request: AppointmentRequest | undefined, state: string): ReturnType<PreparedChange["writes"]> {
  const intake = request && intakeOf(data, request.recordID);
  if (!intake) {
    return [];
  }
  return [{ collection: "intakes", recordID: intake.recordID, changes: { state } }];
}

const { proposeAppointment, declineRequest, ...calendarChanges } = lawCalendar.changes as Record<"proposeAppointment" | "declineRequest", Business["changes"][string]> & Business["changes"];
const refusals = {
  en: "Hello,\n\nWe cannot take your case. The bar of Lyon gives names of lawyers: call it soon, since a time limit can already be running.",
  fr: "Bonjour,\n\nNous ne pouvons pas prendre votre dossier. L’ordre des avocats de Lyon donne des noms d’avocats : appelez-le vite, car un délai court peut-être déjà.",
};

export const lawBusiness: Business = {
  key: "law",
  name: firmName,
  theme: { ink: "#12332b", paper: "#ffffff", panel: "#eef6f2", accent: "#12332b", onAccent: "#ffffff", line: "#cfe0d8", font: '"Libre Franklin Variable", sans-serif', titleFont: '"Hepta Slab Variable", serif' },
  staff: [
    { staffID: "ferrand", name: "Élodie Ferrand", role: "Lawyer" },
    { staffID: "adeyemi", name: "Tunde Adeyemi", role: "Lawyer" },
    { staffID: "jonas", name: "Jonas Weil", role: "Paralegal", without: ["completeDeadline", "proposeInvoice", "markPaid", "closeMatter"] },
  ],
  pack: lawFirmPack,
  seed,
  invariant: lawCalendar.invariant,
  attention,
  views: (data) => [lawCalendar.calendarView(data, "The meetings of the firm. Select one to change or cancel it."), requestsView(data), mattersView(data), deadlinesView(data), documentsView(data), billingView(data)],
  reads: {
    ...lawCalendar.reads,
    readRequests: (data, args) => {
      const { note, requests } = lawCalendar.reads.readRequests?.(data, args) as { note: string; requests: { requestID: string }[] };
      return {
        note: `${note} When conflict is not empty, the firm cannot take this person.`,
        requests: requests.map((entry) => {
          const request = requestIn(data, { requestID: entry.requestID });
          const intake = intakeOf(data, entry.requestID);
          return { ...entry, area: intake?.area, otherSide: intake?.otherSide, countsFrom: letterLine(intake?.letter ?? "", intake?.receivedOn ?? ""), conflict: (request && conflictFor(data, request).blocks) ?? "", namesToCheck: (request && conflictFor(data, request).near) ?? "" };
        }),
        readyToOpen: readyToOpen(data).map((request) => ({ requestID: request.recordID, name: request.name })),
      };
    },
    readMatters: (data, args) => {
      const words = text(args, "search").toLowerCase();
      const found = openMatters(data).filter((matter) => `${matter.recordID} ${matter.client} ${matter.otherSide}`.toLowerCase().includes(words));
      return { today: isoDate(new Date()), matters: found.map((matter) => matterFacts(data, matter)) };
    },
    readDeadlines: (data) => ({
      today: isoDate(new Date()),
      deadlines: deadlinesOf(data).map((deadline) => {
        const matter = matterOf(data, deadline.matterID);
        return { deadlineID: deadline.recordID, matterID: matter.recordID, client: matter.client, lawyer: lawyerName(matter.lawyer), what: deadline.title, lastDay: deadline.date, daysLeft: daysUntil(deadline.date), missingDocuments: missingFrom(data, matter.recordID).map((entry) => entry.name) };
      }),
    }),
    checkName: (data, args) => {
      const found = namesLike(data, text(args, "name"));
      return { found, states: matters(data).filter((matter) => found.some((entry) => entry.matterID === matter.recordID)).map((matter) => ({ matterID: matter.recordID, state: matter.state })), note: "same: the firm knows this name. near: it only looks alike, a person has to check." };
    },
  },
  changes: {
    ...calendarChanges,
    ...lawChanges,
    proposeAppointment: (data, args) => {
      const request = requestIn(data, args);
      const { blocks } = (request && conflictFor(data, request)) ?? { blocks: "" };
      if (blocks !== "") {
        throw new BusinessRefusal(`Conflict of interest: ${blocks}. Decline this request, without saying why.`);
      }
      const change = proposeAppointment(data, args);
      return { ...change, about: [...(change.about ?? []), ...((request && aboutIntake(data, request)) ?? [])], writes: (values) => [...change.writes(values), ...intakeWrite(data, request, "meeting")] };
    },
    declineRequest: (data, args) => {
      const request = requestIn(data, args);
      const change = declineRequest(data, { ...args, message: text(args, "message") || refusals[request?.locale ?? "en"] });
      return { ...change, note: `${change.note ?? ""} Never write the reason when it is a conflict: it would reveal a client.`, writes: (values) => [...change.writes(values), ...intakeWrite(data, request, "closed")] };
    },
  },
  publicReads: {
    ...lawCalendar.publicReads,
    readTimeLimit: (_data, args) => {
      if (!isLetter(args.letter)) {
        throw new BusinessRefusal(`Choose one of: ${Object.keys(lawLetters).join(", ")}.`);
      }
      return { ...countFrom(args.letter, text(args, "receivedOn")), note: "A general rule. A lawyer checks it for each case." };
    },
  },
  publicRequests: {
    ...lawCalendar.publicRequests,
    requestAppointment: (data, args, asked) => {
      const words = rowTexts[asked.locale];
      const area = args.area;
      if (!isArea(area)) {
        throw new BusinessRefusal(`Choose the area: ${Object.keys(lawAreas).join(", ")}.`);
      }
      const otherSide = written(args, "otherSide", words.otherSide, 120);
      const letter = text(args, "letter");
      const receivedOn = text(args, "receivedOn");
      const isCounted = isLetter(letter) && receivedOn !== "";
      if (isCounted) {
        countFrom(letter, receivedOn);
      }
      const base = lawCalendar.publicRequests.requestAppointment?.(data, args, asked);
      if (!base) {
        throw new BusinessRefusal("The calendar is closed.");
      }
      const added = [{ label: words.area, value: words.areas[area] }, { label: words.letter, value: letterLine(letter, receivedOn) }].filter((row) => row.value !== "");
      return {
        ...base,
        card: { ...base.card, rows: [...base.card.rows, ...added, { label: words.otherSide, value: otherSide, name: "otherSide", editable: true }] },
        writes: (contact, requestID) => {
          const intake = { recordID: requestID, area, otherSide, letter: "", receivedOn: "", state: "new" };
          if (isCounted) {
            Object.assign(intake, { letter, receivedOn });
          }
          return [...base.writes(contact, requestID), { collection: "intakes", create: intake }];
        },
      };
    },
  },
};
