import { lawAreas } from "../src/packs/lawFirm.js";
import type { ProposalField } from "../src/contract.js";
import { BusinessRefusal, daysAfter, find, isoDate, rows, spokenDate, text } from "../node/business.js";
import type { Arguments, Business, Collections } from "../node/business.js";
import { howTold, outgoing } from "../node/outbox.js";
import { isSent, sendOrKeep, sentOrKept } from "./appointments.js";
import type { AppointmentRequest } from "./appointments.js";
import { countFrom, isLetter } from "./lawLimits.js";
import { cents, conflictOf, deadlinesOf, euros, firmName, hourlyRate, hoursText, intakeOf, matterOf, matters, missingFrom, nextNumber, paymentDays, unbilledOf, unpaid, vatPercent, worth } from "./lawMatters.js";
import type { Deadline, Invoice, Matter, MatterDocument } from "./lawMatters.js";

export const lawyers = [{ value: "ferrand", label: "Élodie Ferrand" }, { value: "adeyemi", label: "Tunde Adeyemi" }];
const areas = Object.entries(lawAreas).map(([value, label]) => ({ value, label }));
const signature = `\n\n${firmName}\n+33 4 65 71 18 40`;
const today = () => isoDate(new Date());
const longDay = (date: string) => spokenDate(date, { day: "numeric", month: "long", year: "numeric" });
const aboutClient = (matter: Matter) => [{ label: "To", value: `${matter.client}, ${matter.contact}` }];
const matterRead = (matter: Matter) => ({ collection: "matters", recordID: matter.recordID });

function openMatterOf(data: Collections, args: Arguments): Matter {
  const matter = matterOf(data, text(args, "matterID"));
  if (matter.state !== "open") {
    throw new BusinessRefusal("This matter is closed.");
  }
  return matter;
}

function unpaidInvoice(data: Collections, args: Arguments): Invoice {
  const invoice = find<Invoice>(data, "invoices", text(args, "invoiceID"), "This invoice does not exist. Read the matters.");
  if (invoice.state === "paid") {
    throw new BusinessRefusal("This invoice is already paid.");
  }
  return invoice;
}

const lines = (names: string[]) => names.map((name) => `- ${name}`).join("\n");

/** The changes of a law firm that are not about its calendar. */
export const lawChanges: Business["changes"] = {
  openMatter: (data, args) => {
    const request = find<AppointmentRequest>(data, "requests", text(args, "requestID"), "This request does not exist.");
    const intake = intakeOf(data, request.recordID);
    if (intake?.state !== "meeting") {
      throw new BusinessRefusal("Confirm the meeting of this request first.");
    }
    const recordID = nextNumber(matters(data).map((matter) => matter.recordID), 53);
    const lawyer = lawyers[Number(["family", "estates"].includes(intake.area))]?.value ?? "ferrand";
    const fields: ProposalField[] = [
      { name: "client", label: "Client", kind: "text", before: null, value: request.name, editable: true },
      { name: "otherSide", label: "Other side", kind: "text", before: null, value: intake.otherSide, editable: true, optional: true },
      { name: "area", label: "Area", kind: "choice", before: null, value: intake.area, editable: true, options: areas },
      { name: "lawyer", label: "Lawyer", kind: "choice", before: null, value: lawyer, editable: true, options: lawyers },
    ];
    return {
      title: `Open a matter: ${request.name}`,
      note: "The names are checked against every matter once more when you approve.",
      about: [{ label: "Contact", value: request.contact }],
      fields,
      outcomes: [{ key: "open", label: "Open the matter" }],
      reads: [{ collection: "intakes", recordID: intake.recordID }],
      writes: (values) => {
        const { blocks } = conflictOf(data, String(values.client), String(values.otherSide));
        if (blocks !== "") {
          throw new BusinessRefusal(`Conflict of interest: ${blocks}. This matter cannot be opened.`);
        }
        return [
          { collection: "matters", create: { recordID, client: String(values.client), contact: request.contact, otherSide: String(values.otherSide), area: String(values.area), lawyer: String(values.lawyer), openedOn: today(), state: "open" } },
          { collection: "intakes", recordID: intake.recordID, changes: { state: "matter" } },
        ];
      },
      summary: (values) => `Matter ${recordID} opened: ${values.client}`,
    };
  },
  closeMatter: (data, args) => {
    const matter = openMatterOf(data, args);
    const left = [["a deadline", deadlinesOf(data, matter.recordID)], ["hours to bill", unbilledOf(data, matter.recordID)], ["an unpaid invoice", unpaid(data, matter.recordID)]] as const;
    const missing = left.filter(([, found]) => found.length > 0).map(([name]) => name);
    if (missing.length > 0) {
      throw new BusinessRefusal(`${matter.recordID} still has ${missing.join(" and ")}.`);
    }
    return {
      title: `Close matter ${matter.recordID}: ${matter.client}`,
      note: "It stays in the conflict check.",
      fields: [],
      outcomes: [{ key: "close", label: "Close the matter" }],
      reads: [matterRead(matter)],
      writes: () => [{ ...matterRead(matter), changes: { state: "closed" } }],
      summary: () => `Matter ${matter.recordID} closed: ${matter.client}`,
    };
  },
  proposeDeadline: (data, args) => {
    const matter = openMatterOf(data, args);
    let title = text(args, "title") || "Send our answer";
    let date = text(args, "date") || daysAfter(new Date(), 30);
    let rule = "";
    if (isLetter(args.letter)) {
      const count = countFrom(args.letter, text(args, "receivedOn"));
      title = text(args, "title") || `${count.what.charAt(0).toUpperCase()}${count.what.slice(1)}`;
      ({ lastDay: date, rule } = count);
    }
    const about = [{ label: "Client", value: matter.client }];
    if (rule !== "") {
      about.push({ label: "Counted", value: `From ${longDay(text(args, "receivedOn"))}. ${rule}` });
    }
    return {
      title: `Add a deadline: ${matter.recordID}`,
      note: "A lawyer checks the day before anyone relies on it.",
      about,
      fields: [
        { name: "title", label: "What", kind: "text", before: null, value: title, editable: true },
        { name: "date", label: "Last day", kind: "date", before: null, value: date, editable: true },
      ],
      outcomes: [{ key: "add", label: "Add the deadline" }],
      reads: [matterRead(matter)],
      writes: (values) => {
        if (String(values.date) < today()) {
          throw new BusinessRefusal("This day is already past.");
        }
        return [{ collection: "deadlines", create: { recordID: `deadline-${crypto.randomUUID()}`, matterID: matter.recordID, title: String(values.title), date: String(values.date), rule, state: "open" } }];
      },
      summary: (values) => `Deadline for ${matter.client}: ${values.title}, ${longDay(String(values.date))}`,
    };
  },
  completeDeadline: (data, args) => {
    const deadline = find<Deadline>(data, "deadlines", text(args, "deadlineID"), "This deadline does not exist. Read the deadlines.");
    if (deadline.state === "done") {
      throw new BusinessRefusal("This deadline is already done.");
    }
    const { client } = matterOf(data, deadline.matterID);
    return {
      title: `Mark as done: ${deadline.title}`,
      note: "It leaves the list. Approve only once it was filed or held.",
      about: [{ label: "Client", value: `${client}, ${deadline.matterID}` }, { label: "Last day", value: longDay(deadline.date) }],
      fields: [],
      outcomes: [{ key: "done", label: "It is done" }],
      reads: [{ collection: "deadlines", recordID: deadline.recordID }],
      writes: () => [{ collection: "deadlines", recordID: deadline.recordID, changes: { state: "done" } }],
      summary: () => `Done for ${client}: ${deadline.title}`,
    };
  },
  askDocuments: (data, args) => {
    const matter = openMatterOf(data, args);
    const missing = missingFrom(data, matter.recordID);
    if (missing.length === 0) {
      throw new BusinessRefusal(`${matter.client} has sent everything.`);
    }
    const list = lines(missing.map((entry) => entry.name));
    return {
      title: `Ask ${matter.client} for ${missing.length} documents`.replace(/\b1 documents/, "1 document"),
      note: `${howTold(matter.contact)} The list is added under the message.`,
      about: [...aboutClient(matter), { label: "List", value: list }],
      fields: [{ name: "body", label: "Message", kind: "longText", before: null, value: text(args, "message") || `Hello ${matter.client},\n\nTo go on with your matter, we still need the documents below. You can send them by e-mail, or bring them to the firm.`, editable: true }],
      outcomes: [{ key: "send", label: "Ask for them" }],
      final: true,
      reads: missing.map((entry) => ({ collection: "documents", recordID: entry.recordID })),
      writes: (values) => [
        ...missing.map((entry) => ({ collection: "documents", recordID: entry.recordID, changes: { state: "asked", askedOn: today() } })),
        ...outgoing(matter.contact, `Documents for your matter ${matter.recordID}`, `${values.body}\n\n${list}${signature}`),
      ],
      summary: () => `Asked ${matter.client} for: ${missing.map((entry) => entry.name).join(", ")}`,
    };
  },
  receiveDocument: (data, args) => {
    const document = find<MatterDocument>(data, "documents", text(args, "documentID"), "This document does not exist. Read the matters.");
    if (document.state === "received") {
      throw new BusinessRefusal("This document already came in.");
    }
    const { client } = matterOf(data, document.matterID);
    return {
      title: `It came in: ${document.name}`,
      about: [{ label: "Client", value: `${client}, ${document.matterID}` }],
      fields: [],
      outcomes: [{ key: "receive", label: "Mark as received" }],
      reads: [{ collection: "documents", recordID: document.recordID }],
      writes: () => [{ collection: "documents", recordID: document.recordID, changes: { state: "received" } }],
      summary: () => `Received from ${client}: ${document.name}`,
    };
  },
  proposeTime: (data, args) => {
    const matter = openMatterOf(data, args);
    return {
      title: `Time on ${matter.recordID}: ${matter.client}`,
      note: `${euros(hourlyRate)} an hour before VAT. It goes on the next invoice.`,
      fields: [
        { name: "minutes", label: "Minutes", kind: "number", before: null, value: Number(args.minutes) || 30, editable: true, minimum: 5, maximum: 600 },
        { name: "what", label: "What was done", kind: "text", before: null, value: text(args, "what") || "Study of the file", editable: true },
        { name: "date", label: "Day", kind: "date", before: null, value: text(args, "date") || today(), editable: true },
      ],
      outcomes: [{ key: "add", label: "Write it down" }],
      usual: { field: "minutes", most: 240, text: "That is more than four hours in one go. Check the minutes." },
      reads: [matterRead(matter)],
      writes: (values) => {
        if (String(values.date) > today()) {
          throw new BusinessRefusal("This day is still to come.");
        }
        return [{ collection: "time", create: { recordID: `time-${crypto.randomUUID()}`, matterID: matter.recordID, date: String(values.date), minutes: Number(values.minutes), what: String(values.what), invoiceID: "" } }];
      },
      summary: (values) => `${hoursText(Number(values.minutes))} on ${matter.recordID}: ${values.what}`,
    };
  },
  proposeInvoice: (data, args) => {
    const matter = openMatterOf(data, args);
    const entries = unbilledOf(data, matter.recordID);
    if (entries.length === 0) {
      throw new BusinessRefusal(`${matter.recordID} has no hours to bill.`);
    }
    const recordID = nextNumber(rows<Invoice>(data, "invoices").map((invoice) => invoice.recordID), 118);
    const net = cents(entries.reduce((sum, entry) => sum + worth(entry), 0));
    const total = cents(net * (1 + vatPercent / 100));
    const detail = entries.map((entry) => `${longDay(entry.date)}, ${entry.what}, ${hoursText(entry.minutes)}: ${euros(worth(entry))}`).join("\n");
    const sums = `Total before VAT: ${euros(net)}\nVAT ${vatPercent}%: ${euros(cents(total - net))}\nTo pay: ${euros(total)}`;
    return {
      title: `Invoice for ${matter.client}: ${euros(total)}`,
      note: `${howTold(matter.contact)} The hours and the amounts are added under the message. It gets its number when you approve.`,
      about: [...aboutClient(matter), { label: "Hours", value: detail }, { label: "Amounts", value: sums }],
      fields: [
        { name: "dueOn", label: "To pay before", kind: "date", before: null, value: daysAfter(new Date(), paymentDays), editable: true },
        { name: "body", label: "Message", kind: "longText", before: null, value: `Hello ${matter.client},\n\nHere is our invoice for your matter ${matter.recordID}.`, editable: true },
      ],
      outcomes: [{ key: "send", label: "Send the invoice" }],
      final: true,
      reads: entries.map((entry) => ({ collection: "time", recordID: entry.recordID })),
      writes: (values) => [
        { collection: "invoices", create: { recordID, matterID: matter.recordID, net, total, sentOn: today(), dueOn: String(values.dueOn), remindedOn: "", state: "sent" } },
        ...entries.map((entry) => ({ collection: "time", recordID: entry.recordID, changes: { invoiceID: recordID } })),
        ...outgoing(matter.contact, `Invoice ${recordID}, ${firmName}`, `${values.body}\n\nInvoice ${recordID}\n${detail}\n\n${sums}\nBefore ${longDay(String(values.dueOn))}, by bank transfer.${signature}`, { collection: "invoices", recordID, version: 1 }),
      ],
      summary: () => `Invoice ${recordID} for ${matter.client}: ${euros(total)}`,
    };
  },
  remindInvoice: (data, args) => {
    const invoice = unpaidInvoice(data, args);
    const matter = matterOf(data, invoice.matterID);
    return {
      title: `Remind ${matter.client}: invoice ${invoice.recordID}`,
      note: howTold(matter.contact),
      about: [...aboutClient(matter), { label: "To pay", value: `${euros(invoice.total)}, before ${longDay(invoice.dueOn)}` }],
      fields: [{ name: "body", label: "Message", kind: "longText", before: null, value: text(args, "message") || `Hello ${matter.client},\n\nWe have not received the payment of invoice ${invoice.recordID}, ${euros(invoice.total)}, due on ${longDay(invoice.dueOn)}. If it crossed this message, forget this reminder. If something is wrong with it, call us.`, editable: true }],
      outcomes: [{ key: "send", label: "Send the reminder" }],
      final: true,
      reads: [{ collection: "invoices", recordID: invoice.recordID }],
      writes: (values) => [{ collection: "invoices", recordID: invoice.recordID, changes: { remindedOn: today() } }, ...outgoing(matter.contact, `Invoice ${invoice.recordID}: a reminder`, `${values.body}${signature}`)],
      summary: () => `Reminder for invoice ${invoice.recordID}, ${matter.client}`,
    };
  },
  markPaid: (data, args) => {
    const invoice = unpaidInvoice(data, args);
    const { client } = matterOf(data, invoice.matterID);
    return {
      title: `Invoice ${invoice.recordID} is paid`,
      note: "Approve once the money is on the account.",
      about: [{ label: "Client", value: client }, { label: "Amount", value: euros(invoice.total) }],
      fields: [],
      outcomes: [{ key: "paid", label: "Mark as paid" }],
      reads: [{ collection: "invoices", recordID: invoice.recordID }],
      writes: () => [{ collection: "invoices", recordID: invoice.recordID, changes: { state: "paid" } }],
      summary: () => `Invoice ${invoice.recordID} paid by ${client}: ${euros(invoice.total)}`,
    };
  },
  draftClientMessage: (data, args) => {
    const matter = matterOf(data, text(args, "matterID"));
    return {
      title: `Message to ${matter.client}`,
      note: howTold(matter.contact),
      about: aboutClient(matter),
      fields: [{ name: "body", label: "Message", kind: "longText", before: null, value: text(args, "message") || `Hello ${matter.client},`, editable: true }],
      outcomes: sendOrKeep,
      final: isSent,
      reads: [],
      writes: (values) => {
        const body = String(values.body);
        const draft = { recordID: `draft-${crypto.randomUUID()}`, body, contact: matter.contact, patients: [], state: "draft" };
        if (isSent(values)) {
          return [{ collection: "drafts", create: { ...draft, state: "sent" } }, ...outgoing(matter.contact, `Your matter ${matter.recordID}`, body)];
        }
        return [{ collection: "drafts", create: draft }];
      },
      summary: (values) => `${sentOrKept(values)}: message to ${matter.client}`,
    };
  },
};

/** The confirmed requests that can become a matter. */
export const readyToOpen = (data: Collections) => rows<AppointmentRequest>(data, "requests").filter((request) => request.state === "done" && intakeOf(data, request.recordID)?.state === "meeting");
