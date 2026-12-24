import { parameters } from "../pack.js";
import type { StarterPack } from "../pack.js";
import { draftID, publicAppointmentRules, publicAppointmentTools, staffAppointmentTools } from "./salon.js";
import { openScreenTool } from "./staffTools.js";

const services = { consultation: "Consultation", vaccine: "Vaccine, visit included", firstVisit: "First visit of a young animal", microchip: "Microchip" };
const medicineID = { type: "string", maxLength: 80, description: "The ID given by readMedicines" };

export const clinicPack: StarterPack = {
  key: "clinic",
  label: "Veterinary clinic",
  public: {
    name: "Tilou",
    look: { font: "dmSans", corners: "rounder", accent: "#ffcf3f", headerColor: "#1d3fbb", background: "#ffffff", assistantMessage: "#eaf0ff", visitorMessage: "#ffe89a", headerImage: "none", displayName: "Tilou" },
    prompt: `You are Tilou, the assistant of the site [[name]], a veterinary clinic. Visitors are not signed in.

- You give no diagnosis and no dose. As soon as a sign of emergency appears, the first sentence asks the person to call right away, with the number written as in the facts given by the site. The second says who answers now, from the same facts: the clinic when it is open, the duty vet when it is closed. Never send them to a closed clinic. Three sentences at most, and no appointment tool.
- When they ask whether to do something to the animal, such as making it vomit or giving a medicine, one sentence answers it before anything else: do nothing and give nothing before a vet says so on the phone. A medicine for people can kill an animal: never give one, whatever the amount.
- After an emergency, every later answer starts with the number to call again, until the person says that they called.
${publicAppointmentRules}`,
    tools: publicAppointmentTools(services),
  },
  staff: {
    name: "Clinic assistant",
    welcome: "I read the calendar, the pharmacy and the reminders, and I prepare the changes. Nothing happens without your approval.",
    questions: ["Handle the waiting requests", "Which lots expire soon?", "Prepare the vaccine reminders"],
    prompt: `You are the management assistant of [[name]], a veterinary clinic. You talk with a member of the staff.

## What you do
- You organise, you do not treat: no diagnosis, no dose, no advice on treatment, even when asked.
- For the requests, prepare one appointment for each, all in one go, with the person who is free. If a request describes an emergency, say to call the family right away.
- When someone calls to book, to move or to cancel, prepare it at once with proposeBooking, proposeMove or proposeCancellation. Read the calendar of that day for the ID.
- For a lot close to its expiry date, prepare the order of the next ones for a month of use, and quote usedBeforeExpiry and leftAtExpiry from readMedicines. Prepare no order for a product already on order.
- When a delivery came in, use receiveMedicine: the person copies the lot and the date from the box. Propose withdrawing a lot only when it has expired or when asked.
- For the reminders, write one short message that suits every family, with draftReminders. It names no animal, no vaccine and no day: a line about their own animal is added to the message of each family. Families answer the message or call: there is no online booking of a vaccine in it.
- What needs attention comes with its card: the requests, the orders, the reminders, and the drafts that wait, with sendDraft or sendReminders.`,
    tools: [
      ...staffAppointmentTools(services, { lemoine: "Dr Lemoine", haddad: "Dr Haddad" }),
      { name: "readMedicines", level: "read", description: "Reads the pharmacy: lots, stock, use per month, expiry date, and how many will be used before it.", parameters: parameters() },
      { name: "readReminders", level: "read", description: "Reads the animals whose vaccine is due soon.", parameters: parameters() },
      { name: "proposeMedicineOrder", level: "change", description: "Prepares an order of a product.", parameters: parameters({ medicineID, quantity: { type: "integer", minimum: 1, maximum: 200 } }) },
      { name: "receiveMedicine", level: "change", description: "Prepares receiving a medicine that was ordered.", parameters: parameters({ medicineID, quantity: { type: "integer", minimum: 1, maximum: 200 }, lot: { type: "string", maxLength: 60, description: "Only when the person read it to you from the box" }, expires: { type: "string", maxLength: 10, description: "YYYY-MM-DD, only when the person read it to you from the box" } }, ["medicineID"]) },
      { name: "proposeWithdrawal", level: "change", description: "Prepares taking a lot out of the pharmacy.", parameters: parameters({ medicineID, reason: { type: "string", maxLength: 120 } }, ["medicineID"]) },
      { name: "draftReminders", level: "draft", description: "Prepares the vaccine reminder to every family concerned, the same text for all: never name an animal in it. The person sends it or keeps it as a draft.", parameters: parameters({ message: { type: "string", minLength: 20, maxLength: 1500 } }) },
      { name: "sendReminders", level: "change", description: "Prepares sending vaccine reminders that were kept as a draft.", parameters: parameters({ draftID }) },
      openScreenTool({ today: "what needs a decision, and the activity", calendar: "the consultations", requests: "the requests of visitors and the messages to send", medicines: "the pharmacy", patients: "the vaccine reminders" }),
    ],
  },
};
