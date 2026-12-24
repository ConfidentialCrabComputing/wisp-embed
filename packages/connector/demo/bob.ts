import type { Attention, Tone } from "../src/contract.js";
import type { ViewAction } from "../src/office/view.js";
import { salonPack } from "../src/packs/salon.js";
import { BusinessRefusal, daysAfter, find, rows, text } from "../node/business.js";
import type { Business, Collections, StoredRecord } from "../node/business.js";
import { createAppointments } from "./appointments.js";
import type { Appointments, Service } from "./appointments.js";

interface Supply extends StoredRecord {
  name: string;
  left: number;
  weekly: number;
  supplier: string;
  ordered: number;
}

export const bobServices: Service[] = [
  { serviceID: "bob", name: "The bob", minutes: 50, price: "€68" },
  { serviceID: "short", name: "The short cut", minutes: 40, price: "€58" },
  { serviceID: "layers", name: "Long layers", minutes: 60, price: "€74" },
  { serviceID: "fringe", name: "Just the fringe", minutes: 15, price: "€18" },
  { serviceID: "gloss", name: "The gloss", minutes: 30, price: "€45" },
  { serviceID: "plant", name: "Plant colour", minutes: 120, price: "€85", firstTimeAfterDays: 3 },
  { serviceID: "balayage", name: "Balayage", minutes: 150, price: "from €140", firstTimeAfterDays: 3 },
];

export const bobCalendar: Appointments = createAppointments({
  business: "bob studio",
  closed: "The salon is closed.",
  hours: { 2: [10, 19.5], 3: [10, 19.5], 4: [10, 21], 5: [10, 19.5], 6: [9.5, 18] },
  people: [
    { personID: "bob", name: "Bob", weekdays: [2, 3, 4, 5, 6] },
    { personID: "ines", name: "Inès", weekdays: [2, 4, 5, 6] },
    { personID: "jun", name: "Jun", weekdays: [4, 5, 6] },
  ],
  services: bobServices,
});

const supplies = (data: Collections) => rows<Supply>(data, "supplies");
const weeksLeft = (supply: Supply) => supply.left / supply.weekly;

function seed(today: Date): Collections {
  const data: Collections = {
    appointments: bobCalendar.seedAppointments(today, ["Camille R.", "Nora B.", "Alix D.", "Sam T.", "Judith M.", "Élie P.", "Rosa V.", "Yann L."]),
    drafts: [],
    outbox: [],
    requests: [],
    supplies: [
      { recordID: "copper-henna", version: 1, name: "Copper henna, 500 g", left: 1, weekly: 2, supplier: "Terre de Plantes", ordered: 0 },
      { recordID: "clear-gloss", version: 1, name: "Clear gloss", left: 9, weekly: 3, supplier: "Studio Color", ordered: 0 },
      { recordID: "lightener", version: 1, name: "Lightening powder", left: 6, weekly: 1, supplier: "Studio Color", ordered: 0 },
      { recordID: "towels", version: 1, name: "Towels, pack of 12", left: 4, weekly: 1, supplier: "Lin & Co", ordered: 0 },
    ],
  };
  const slot = (serviceID: string, skip: number) => {
    const day = bobCalendar.freeSlots(data, serviceID, 14).filter((entry) => entry.slots.length > 1)[skip];
    return { date: day?.date ?? daysAfter(today, 2), start: day?.slots[1]?.start ?? "10:00" };
  };
  const plain = { locale: "en", firstTime: "", before: "", moves: "" };
  data.requests = [
    { recordID: "request-1", version: 1, serviceID: "balayage", ...slot("balayage", 3), name: "Lise Martin", message: "Brown hair, never coloured.", contact: "06 39 98 44 10", ...plain, firstTime: "yes", at: daysAfter(today, -1), state: "open" },
    { recordID: "request-2", version: 1, serviceID: "bob", ...slot("bob", 0), name: "Nadège Lopez", message: "", contact: "nadege@mail.example", ...plain, at: daysAfter(today, 0), state: "open" },
  ];
  return data;
}

function lasts(supply: Supply): string {
  const days = Math.round(weeksLeft(supply) * 7);
  if (days < 14) {
    return `about ${days} days`;
  }
  return `about ${Math.round(days / 7)} weeks`;
}

function supplyTone(supply: Supply): Tone {
  if (weeksLeft(supply) < 1 && supply.ordered === 0) {
    return "urgent";
  }
  if (weeksLeft(supply) < 3 && supply.ordered === 0) {
    return "warning";
  }
  return "good";
}

function attention(data: Collections): Attention[] {
  const low = supplies(data).filter((supply) => supplyTone(supply) === "urgent");
  return [...bobCalendar.attention(data), ...low.map((supply) => ({ key: supply.recordID, view: "supplies", tone: "warning" as const, title: `${supply.name}: less than a week left`, detail: `${supply.left} left, ${supply.weekly} used per week.`, question: `Should we reorder ${supply.name}?` }))];
}

function received(supply: Supply): ViewAction[] {
  if (supply.ordered === 0) {
    return [];
  }
  return [{ label: "Mark as received", tool: "receiveSupply", arguments: { supplyID: supply.recordID } }];
}

export const bobBusiness: Business = {
  key: "bob",
  name: "bob studio",
  theme: { ink: "#5f1722", paper: "#fff6f3", panel: "#ffe6de", accent: "#a42d38", onAccent: "#ffffff", line: "#eec9bf", font: '"Manrope Variable", sans-serif', titleFont: '"DM Sans Variable", sans-serif' },
  staff: [
    { staffID: "bob", name: "Bob Marchetti", role: "Owner" },
    { staffID: "ines", name: "Inès Kaddour", role: "Colourist", without: ["proposeSupplyOrder"] },
  ],
  pack: salonPack,
  seed,
  invariant: bobCalendar.invariant,
  attention,
  views: (data) => [
    bobCalendar.calendarView(data, "Who cuts whose hair, and when. Select an appointment to change or cancel it."),
    bobCalendar.requestsView(data),
    {
      kind: "table",
      key: "supplies",
      label: "Supplies",
      intro: "Basin and colour products, and how long they will last.",
      columns: ["Product", "Left", "Per week", "On order"],
      empty: "No supplies.",
      rows: supplies(data).map((supply) => ({
        recordID: supply.recordID,
        cells: [{ text: supply.name, detail: supply.supplier }, { text: String(supply.left), detail: lasts(supply), tone: supplyTone(supply), level: Math.min(1, weeksLeft(supply) / 6) }, { text: String(supply.weekly) }, { text: String(supply.ordered || "—") }],
        actions: [{ label: "Order", tool: "proposeSupplyOrder", arguments: { supplyID: supply.recordID, quantity: supply.weekly * 4 } }, ...received(supply)],
      })),
    },
  ],
  reads: { ...bobCalendar.reads, readSupplies: (data) => ({ supplies: supplies(data).map((supply) => ({ supplyID: supply.recordID, name: supply.name, left: supply.left, usedPerWeek: supply.weekly, supplier: supply.supplier, ordered: supply.ordered, lasts: lasts(supply) })) }) },
  changes: {
    ...bobCalendar.changes,
    proposeSupplyOrder: (data, args) => {
      const supply = find<Supply>(data, "supplies", text(args, "supplyID"), "This product does not exist.");
      return {
        title: `Order ${supply.name}`,
        note: `${supply.left} left, ${supply.weekly} per week.`,
        fields: [{ name: "quantity", label: "Quantity", kind: "number", before: null, value: Number(args.quantity) || supply.weekly * 4, editable: true, minimum: 1, maximum: 100 }, { name: "supplier", label: "Supplier", kind: "text", before: null, value: supply.supplier, editable: false }],
        outcomes: [{ key: "order", label: "Order" }],
        usual: { field: "quantity", most: supply.weekly * 12, text: `That is more than three months of ${supply.name}. Check the quantity.` },
        reads: [{ collection: "supplies", recordID: supply.recordID }],
        writes: (values) => [{ collection: "supplies", recordID: supply.recordID, changes: { ordered: supply.ordered + Number(values.quantity) } }],
        summary: (values) => `Order of ${values.quantity} ${supply.name} from ${supply.supplier}`,
      };
    },
    receiveSupply: (data, args) => {
      const supply = find<Supply>(data, "supplies", text(args, "supplyID"), "This product does not exist.");
      if (supply.ordered === 0) {
        throw new BusinessRefusal(`${supply.name} is not on order.`);
      }
      return {
        title: `Receive ${supply.name}`,
        note: `${supply.ordered} on order. What is missing stays on order.`,
        fields: [{ name: "quantity", label: "Quantity received", kind: "number", before: null, value: Math.min(Number(args.quantity) || supply.ordered, supply.ordered), editable: true, minimum: 1, maximum: supply.ordered }],
        outcomes: [{ key: "receive", label: "Receive" }],
        reads: [{ collection: "supplies", recordID: supply.recordID }],
        writes: (values) => [{ collection: "supplies", recordID: supply.recordID, changes: { left: supply.left + Number(values.quantity), ordered: supply.ordered - Number(values.quantity) } }],
        summary: (values) => `Received ${values.quantity} ${supply.name}: ${supply.left + Number(values.quantity)} left`,
      };
    },
  },
  publicReads: bobCalendar.publicReads,
  publicRequests: bobCalendar.publicRequests,
};
