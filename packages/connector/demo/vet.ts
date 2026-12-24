import type { Attention, Tone } from "../src/contract.js";
import { clinicPack } from "../src/packs/clinic.js";
import { BusinessRefusal, daysAfter, find, spokenDate, isoDate, rows, text } from "../node/business.js";
import type { Business, Collections, StoredRecord, Write } from "../node/business.js";
import { createAppointments, isSent, sendOrKeep } from "./appointments.js";
import type { Appointments, Draft } from "./appointments.js";
import { isEmail, outboxChangesReopening, outgoing, toldState } from "../node/outbox.js";
import type { ViewAction } from "../src/office/view.js";

interface Medicine extends StoredRecord {
  name: string;
  lot: string;
  left: number;
  monthly: number;
  expires: string;
  ordered: number;
  withdrawn: boolean;
}

interface Patient extends StoredRecord {
  name: string;
  species: string;
  owner: string;
  vaccine: string;
  due: string;
  contact: string;
  reminded: "no" | "ready" | "sent";
}

export const vetCalendar: Appointments = createAppointments({
  business: "Linden Vet Clinic",
  closed: "The clinic is closed. The Angers duty vet takes over.",
  hours: { 1: [8.5, 19], 2: [8.5, 19], 3: [8.5, 19], 4: [8.5, 19], 5: [8.5, 19], 6: [9, 13] },
  people: [
    { personID: "lemoine", name: "Dr Lemoine", weekdays: [1, 2, 4, 5, 6] },
    { personID: "haddad", name: "Dr Haddad", weekdays: [1, 3, 4, 5] },
  ],
  services: [
    { serviceID: "consultation", name: "Consultation", minutes: 25, price: "€44 to €46" },
    { serviceID: "vaccine", name: "Vaccine, visit included", minutes: 25, price: "€64 to €68" },
    { serviceID: "firstVisit", name: "First visit", minutes: 40, price: "€46" },
    { serviceID: "microchip", name: "Microchip", minutes: 25, price: "€72" },
  ],
});

const medicines = (data: Collections) => rows<Medicine>(data, "medicines");
const patients = (data: Collections) => rows<Patient>(data, "patients");
const soon = () => daysAfter(new Date(), 45);
const expiring = (data: Collections) => medicines(data).filter((entry) => !entry.withdrawn && entry.expires <= soon());
const due = (data: Collections) => patients(data).filter((patient) => patient.reminded === "no" && patient.due <= daysAfter(new Date(), 30));

function seed(today: Date): Collections {
  const patient = (name: string, species: string, owner: string, vaccine: string, inDays: number, contact: string) => ({ recordID: name.toLowerCase(), version: 1, name, species, owner, vaccine, due: daysAfter(today, inDays), contact, reminded: "no" });
  const data: Collections = {
    appointments: vetCalendar.seedAppointments(today, ["Oslo, labrador", "Moka, cat", "Pixel, pug", "Naya, husky", "Biscuit, cat", "Rio, beagle", "Plume, cat", "Igor, collie", "Figue, cat", "Taiga, setter", "Mochi, rabbit", "Nino, terrier"]),
    drafts: [],
    outbox: [],
    requests: [],
    medicines: [
      { recordID: "vaccine-dog", version: 1, name: "Dog vaccine DHPPi", lot: "CH-2291", left: 14, monthly: 22, expires: daysAfter(today, 24), ordered: 0, withdrawn: false },
      { recordID: "vaccine-cat", version: 1, name: "Cat vaccine FVRCP", lot: "FT-1180", left: 9, monthly: 16, expires: daysAfter(today, 31), ordered: 0, withdrawn: false },
      { recordID: "wormer", version: 1, name: "Dog wormer, box", lot: "VM-0472", left: 31, monthly: 12, expires: daysAfter(today, 410), ordered: 0, withdrawn: false },
      { recordID: "microchips", version: 1, name: "Microchips", lot: "ID-7730", left: 5, monthly: 11, expires: daysAfter(today, 900), ordered: 0, withdrawn: false },
      { recordID: "eye-drops", version: 1, name: "Antibiotic eye drops", lot: "CO-3315", left: 8, monthly: 3, expires: daysAfter(today, 160), ordered: 0, withdrawn: false },
    ],
    patients: [patient("Oslo", "dog", "Rey family", "DHPPi", 6, "rey@mail.example"), patient("Moka", "cat", "Mr Tran", "FVRCP", 9, "tran@mail.example"), patient("Pixel", "dog", "Ms Aubry", "DHPPi", 12, "aubry@mail.example"), patient("Biscuit", "cat", "Diallo family", "FVRCP", 15, "06 39 98 55 21"), patient("Rio", "dog", "Mr Costa", "DHPPi", 21, "costa@mail.example"), patient("Plume", "cat", "Ms Kerr", "FVRCP", 70, "kerr@mail.example")],
  };
  const day = vetCalendar.freeSlots(data, "firstVisit").find((entry) => entry.slots.length > 0);
  data.requests = [{ recordID: "request-1", version: 1, locale: "en", firstTime: "", before: "", moves: "", serviceID: "firstVisit", date: day?.date ?? daysAfter(today, 1), start: day?.slots[0]?.start ?? "09:00", name: "Ms Nowak", message: "9-week-old puppy, a little shy.", contact: "06 39 98 71 03", at: isoDate(today), state: "open" }];
  return data;
}

/* Counted here, so that everyone who asks gets the same estimate. */
function untilExpiry(entry: Medicine): { daysToExpiry: number; usedBeforeExpiry: number; leftAtExpiry: number; lostIfWithdrawnNow: number } {
  const days = Math.max(0, Math.round((Date.parse(entry.expires) - Date.parse(isoDate(new Date()))) / 86_400_000));
  const used = Math.min(entry.left, Math.floor((days / 30) * entry.monthly));
  return { daysToExpiry: days, usedBeforeExpiry: used, leftAtExpiry: entry.left - used, lostIfWithdrawnNow: entry.left };
}

function medicineTone(entry: Medicine): Tone {
  if (entry.expires <= soon()) {
    return "warning";
  }
  return "good";
}

const familyLine = (patient: Patient) => `${patient.name}, ${patient.owner}: ${patient.contact}`;

const factLine = (entry: Patient) => `${entry.name}: ${entry.vaccine} vaccine, due on ${spokenDate(entry.due)}.`;

function letterTo(entry: Patient, body: string): string {
  const [greeting = "Hello,"] = /^(?:hello|dear)\b[^,.!\n]*[,.!]/i.exec(body) ?? [];
  const rest = body.replace(greeting, "").trim();
  return [greeting, `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`, factLine(entry), "Linden Vet Clinic, +33 2 61 91 04 20"].join("\n\n");
}

function remind(chosen: Patient[], body: string): Write[] {
  return chosen.flatMap((entry) => [
    { collection: "patients", recordID: entry.recordID, changes: { reminded: "sent" } },
    ...outgoing(entry.contact, `${entry.name}: vaccine due on ${spokenDate(entry.due, { day: "numeric", month: "long" })}`, letterTo(entry, body), { collection: "patients", recordID: entry.recordID, version: entry.version + 1 }),
  ]);
}

/** Each product once, with what is left over all its lots. */
function stockOf(data: Collections): { entry: Medicine; left: number; isOrdered: boolean }[] {
  return medicines(data)
    .filter((entry, index, all) => all.findIndex((candidate) => candidate.name === entry.name) === index)
    .map((entry) => {
      const lots = medicines(data).filter((lot) => lot.name === entry.name);
      return { entry, left: lots.filter((lot) => !lot.withdrawn).reduce((sum, lot) => sum + lot.left, 0), isOrdered: lots.some((lot) => lot.ordered > 0) };
    });
}

/** How the families will hear, such as "4 e-mails, 1 call to make (Biscuit)". */
function reach(chosen: Patient[]): string {
  const calls = chosen.filter((entry) => !isEmail(entry.contact));
  const parts = [`${chosen.length - calls.length} e-mails`];
  if (calls.length === 1) {
    parts.push(`1 call to make (${calls[0]?.name})`);
  }
  if (calls.length > 1) {
    parts.push(`${calls.length} calls to make (${calls.map((entry) => entry.name).join(", ")})`);
  }
  return parts.join(", ");
}

function attention(data: Collections): Attention[] {
  const found = vetCalendar.attention(data);
  for (const { entry, left } of stockOf(data).filter((product) => product.left === 0 && !product.isOrdered)) {
    found.push({ key: `out-${entry.recordID}`, view: "medicines", tone: "urgent", title: `${entry.name}: none left`, detail: `${left} in stock, ${entry.monthly} used per month, and none is on order.`, question: `Should we order ${entry.name}?` });
  }
  for (const entry of expiring(data)) {
    found.push({ key: entry.recordID, view: "medicines", tone: "warning", title: `${entry.name}: lot ${entry.lot}`, detail: `${entry.left} doses expire on ${spokenDate(entry.expires, { day: "numeric", month: "long" })}.`, question: `What should we do with lot ${entry.lot}?` });
  }
  if (due(data).length > 0) {
    found.push({ key: "reminders", view: "patients", tone: "plain", title: `${due(data).length} vaccine reminders to send`, detail: "The vaccines are due within 30 days.", question: "Prepare the vaccine reminders." });
  }
  for (const { entry, left, isOrdered } of stockOf(data)) {
    if (left > 0 && left < entry.monthly / 2 && !isOrdered) {
      found.push({ key: `low-${entry.recordID}`, view: "medicines", tone: "plain", title: `${entry.name}: low stock`, detail: `${left} in stock, ${entry.monthly} used per month.`, question: `Should we order ${entry.name}?` });
    }
  }
  return found;
}

function lotActions(entry: Medicine): ViewAction[] {
  const actions: ViewAction[] = [];
  if (entry.ordered > 0) {
    actions.push({ label: "Mark as received", tool: "receiveMedicine", arguments: { medicineID: entry.recordID } });
  }
  if (!entry.withdrawn) {
    actions.push({ label: "Withdraw the lot", tool: "proposeWithdrawal", arguments: { medicineID: entry.recordID } });
  }
  return actions;
}

const state = (entry: Medicine) => {
  if (entry.withdrawn) {
    return "Withdrawn";
  }
  return `${entry.left}`;
};

export const vetBusiness: Business = {
  key: "vet",
  name: "Linden Vet Clinic",
  theme: { ink: "#12204f", paper: "#ffffff", panel: "#eef3ff", accent: "#1d3fbb", onAccent: "#ffffff", line: "#d3dcf5", font: '"Instrument Sans Variable", sans-serif', titleFont: '"Bricolage Grotesque Variable", sans-serif' },
  staff: [
    { staffID: "lemoine", name: "Dr Claire Lemoine", role: "Veterinarian" },
    { staffID: "desk", name: "Hugo Petit", role: "Front desk", without: ["proposeWithdrawal"] },
  ],
  pack: clinicPack,
  seed,
  invariant: vetCalendar.invariant,
  attention,
  views: (data) => [
    vetCalendar.calendarView(data, "This week’s consultations. Select an appointment to change or cancel it."),
    vetCalendar.requestsView(data),
    {
      kind: "table",
      key: "medicines",
      label: "Pharmacy",
      intro: "The lots, what is left of them and when they expire.",
      columns: ["Product", "In stock", "Per month", "Expires", "On order"],
      empty: "The pharmacy is empty.",
      rows: medicines(data).map((entry) => ({
        recordID: entry.recordID,
        cells: [{ text: entry.name, detail: `Lot ${entry.lot}` }, { text: state(entry), level: Math.min(1, entry.left / entry.monthly) }, { text: String(entry.monthly) }, { text: spokenDate(entry.expires, { day: "numeric", month: "short", year: "numeric" }), tone: medicineTone(entry) }, { text: String(entry.ordered || "—") }],
        actions: [{ label: "Order", tool: "proposeMedicineOrder", arguments: { medicineID: entry.recordID, quantity: entry.monthly } }, ...lotActions(entry)],
      })),
    },
    {
      kind: "table",
      key: "patients",
      label: "Reminders",
      intro: "Vaccines that are due soon.",
      columns: ["Animal", "Vaccine", "Due", "Reminder"],
      empty: "No reminders.",
      rows: patients(data).map((entry) => {
        let reminder = "To send";
        let tone: Tone = "warning";
        const told = toldState(data, "patients", entry.recordID);
        if (told === "toCall") {
          reminder = "Call to make, in Requests";
        } else if (told === "failed" || told === "toSend") {
          reminder = "The e-mail did not leave";
          tone = "urgent";
        } else if (entry.reminded === "sent") {
          reminder = "Done";
          tone = "good";
        } else if (entry.reminded === "ready") {
          reminder = "Draft to send, in Requests";
        } else if (entry.due > daysAfter(new Date(), 30)) {
          reminder = "Later";
          tone = "plain";
        }
        return { recordID: entry.recordID, cells: [{ text: entry.name, detail: `${entry.species}, ${entry.owner}` }, { text: entry.vaccine }, { text: spokenDate(entry.due, { day: "numeric", month: "long" }) }, { text: reminder, tone }], actions: [] };
      }),
    },
  ],
  reads: {
    ...vetCalendar.reads,
    readMedicines: (data) => ({ today: isoDate(new Date()), medicines: medicines(data).map((entry) => ({ medicineID: entry.recordID, name: entry.name, lot: entry.lot, left: entry.left, usedPerMonth: entry.monthly, expires: entry.expires, ...untilExpiry(entry), ordered: entry.ordered, withdrawn: entry.withdrawn })) }),
    readReminders: (data) => ({ today: isoDate(new Date()), due: due(data).map((entry) => ({ patientID: entry.recordID, animal: entry.name, species: entry.species, vaccine: entry.vaccine, due: entry.due })) }),
  },
  changes: {
    ...vetCalendar.changes,
    ...outboxChangesReopening({ patients: { reminded: "no" } }),
    proposeMedicineOrder: (data, args) => {
      const entry = find<Medicine>(data, "medicines", text(args, "medicineID"), "This product does not exist.");
      return {
        title: `Order ${entry.name}`,
        note: `${entry.left} in stock, ${entry.monthly} used per month.`,
        fields: [{ name: "quantity", label: "Quantity", kind: "number", before: null, value: Number(args.quantity) || entry.monthly, editable: true, minimum: 1, maximum: 200 }],
        outcomes: [{ key: "order", label: "Order" }],
        usual: { field: "quantity", most: entry.monthly * 4, text: `That is more than four months of ${entry.name}. Check the quantity.` },
        reads: [{ collection: "medicines", recordID: entry.recordID }],
        writes: (values) => [{ collection: "medicines", recordID: entry.recordID, changes: { ordered: entry.ordered + Number(values.quantity) } }],
        summary: (values) => `Order of ${values.quantity} ${entry.name}`,
      };
    },
    receiveMedicine: (data, args) => {
      const entry = find<Medicine>(data, "medicines", text(args, "medicineID"), "This product does not exist.");
      if (entry.ordered === 0) {
        throw new BusinessRefusal(`${entry.name} is not on order.`);
      }
      return {
        title: `Receive ${entry.name}`,
        note: `${entry.ordered} on order. Copy the lot and the expiry date from the box. What is missing stays on order.`,
        about: [{ label: "Lot in stock now", value: `${entry.lot}, ${state(entry)} left, expires ${spokenDate(entry.expires, { day: "numeric", month: "long", year: "numeric" })}` }],
        outcomes: [{ key: "receive", label: "Receive" }],
        fields: [
          { name: "quantity", label: "Quantity received", kind: "number", before: null, value: Math.min(Number(args.quantity) || entry.ordered, entry.ordered), editable: true, minimum: 1, maximum: entry.ordered },
          { name: "lot", label: "Lot on the box", kind: "text", before: null, value: text(args, "lot"), editable: true },
          { name: "expires", label: "Expiry on the box", kind: "date", before: null, value: text(args, "expires"), editable: true },
        ],
        reads: [{ collection: "medicines", recordID: entry.recordID }],
        writes: (values): Write[] => {
          const quantity = Number(values.quantity);
          const ordered = entry.ordered - quantity;
          const lot = String(values.lot).trim();
          const known = medicines(data).find((candidate) => candidate.name === entry.name && candidate.lot.toLowerCase() === lot.toLowerCase());
          if (known?.withdrawn) {
            throw new BusinessRefusal(`Lot ${known.lot} was withdrawn. Check the lot on the box.`);
          }
          if (known && known.expires !== values.expires) {
            throw new BusinessRefusal(`Lot ${known.lot} is known with another expiry date: ${known.expires}. Check the box.`);
          }
          if (known?.recordID === entry.recordID) {
            return [{ collection: "medicines", recordID: entry.recordID, changes: { left: entry.left + quantity, ordered } }];
          }
          if (known) {
            return [{ collection: "medicines", recordID: entry.recordID, changes: { ordered } }, { collection: "medicines", recordID: known.recordID, changes: { left: known.left + quantity } }];
          }
          return [
            { collection: "medicines", recordID: entry.recordID, changes: { ordered } },
            { collection: "medicines", create: { recordID: `medicine-${crypto.randomUUID()}`, name: entry.name, lot, left: quantity, monthly: entry.monthly, expires: String(values.expires), ordered: 0, withdrawn: false } },
          ];
        },
        summary: (values) => `Received ${values.quantity} ${entry.name}, lot ${values.lot}`,
      };
    },
    proposeWithdrawal: (data, args) => {
      const entry = find<Medicine>(data, "medicines", text(args, "medicineID"), "This product does not exist.");
      if (entry.withdrawn) {
        throw new BusinessRefusal("This lot is already withdrawn.");
      }
      return {
        title: `Withdraw lot ${entry.lot}`,
        note: `${entry.name}, expires on ${spokenDate(entry.expires)}.`,
        fields: [
          { name: "left", label: "Doses in stock", kind: "number", before: entry.left, value: 0, editable: false },
          { name: "reason", label: "Reason", kind: "text", before: null, value: text(args, "reason") || "Expires soon", editable: true },
        ],
        outcomes: [{ key: "withdraw", label: "Withdraw the lot" }],
        reads: [{ collection: "medicines", recordID: entry.recordID }],
        writes: () => [{ collection: "medicines", recordID: entry.recordID, changes: { left: 0, withdrawn: true } }],
        summary: (values) => `Lot ${entry.lot} withdrawn: ${entry.left} doses (${values.reason})`,
      };
    },
    draftReminders: (data, args) => {
      const chosen = due(data);
      if (chosen.length === 0) {
        throw new BusinessRefusal("No reminder to send.");
      }
      return {
        title: `Vaccine reminder for ${chosen.length} animals`,
        note: `${reach(chosen)}. A line about the animal and the name of the clinic are added to each message.`,
        about: [{ label: "To", value: chosen.map(familyLine).join("\n") }, { label: "Added", value: chosen.slice(0, 1).map(factLine).join("") }],
        fields: [{ name: "body", label: "Message", kind: "longText", before: null, value: text(args, "message") || "Hello, your pet’s vaccine is due soon. Call us or answer this message to choose a time.", editable: true }],
        outcomes: sendOrKeep,
        final: isSent,
        reads: chosen.map((entry) => ({ collection: "patients", recordID: entry.recordID })),
        writes: (values) => {
          const draft = { recordID: `draft-${crypto.randomUUID()}`, body: String(values.body), contact: "", patients: chosen.map((entry) => entry.recordID), state: "draft" };
          if (isSent(values)) {
            return [{ collection: "drafts", create: { ...draft, state: "sent" } }, ...remind(chosen, draft.body)];
          }
          return [{ collection: "drafts", create: draft }, ...chosen.map((entry) => ({ collection: "patients", recordID: entry.recordID, changes: { reminded: "ready" } }))];
        },
        summary: (values) => {
          if (isSent(values)) {
            return `Vaccine reminders: ${reach(chosen)}`;
          }
          return `Draft kept: reminders for ${chosen.map((entry) => entry.name).join(", ")}`;
        },
      };
    },
    sendReminders: (data, args) => {
      const draft = find<Draft>(data, "drafts", text(args, "draftID"), "This draft does not exist.");
      const chosen = patients(data).filter((entry) => draft.patients.includes(entry.recordID));
      if (draft.state !== "draft") {
        throw new BusinessRefusal("These reminders were already sent.");
      }
      if (chosen.length === 0) {
        throw new BusinessRefusal("This draft is a reply, not a reminder. Send it with sendDraft.");
      }
      return {
        title: `Send ${chosen.length} vaccine reminders`,
        note: `${reach(chosen)}.`,
        about: [{ label: "To", value: chosen.map(familyLine).join("\n") }],
        outcomes: [{ key: "send", label: `Send ${chosen.length} reminders` }],
        fields: [{ name: "body", label: "Message", kind: "longText", before: null, value: draft.body, editable: true }],
        final: true,
        reads: [{ collection: "drafts", recordID: draft.recordID }],
        writes: (values) => [
          { collection: "drafts", recordID: draft.recordID, changes: { state: "sent", body: String(values.body) } },
          ...remind(chosen, String(values.body)),
        ],
        summary: () => `Vaccine reminders: ${reach(chosen)}`,
      };
    },
  },
  publicReads: vetCalendar.publicReads,
  publicRequests: vetCalendar.publicRequests,
};
