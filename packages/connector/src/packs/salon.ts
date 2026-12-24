import { themeStyles } from "@usewisp/embed-protocol/themes";
import { parameters } from "../pack.js";
import type { PackTool, PublicToolLevel, StarterPack, ToolLevel } from "../pack.js";
import { messageTools, openScreenTool } from "./staffTools.js";

const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Day, YYYY-MM-DD" };
const start = { type: "string", pattern: "^\\d{2}:\\d{2}$", description: "Start time, HH:MM" };
const requestID = { type: "string", maxLength: 80, description: "The ID given by readRequests" };
export const draftID = { type: "string", maxLength: 120, description: "The draftID given by readMessages" };
const named = (entries: Record<string, string>) => ({ type: "string", enum: Object.keys(entries), description: Object.entries(entries).map(([key, name]) => `${key}: ${name}`).join(", ") });

export const publicAppointmentRules = `- Answer in two or three simple sentences, from the page the visitor has open, the reference material and your tools. Never invent a price, a date or an opening time.
- For a slot, always call readFreeSlots. Never work out the date of a weekday yourself: call it without from, then read the label of each day. A day marked closed has no slot because the business is closed that day. Offer three slots at most, at different moments, always with offerChoices, each with its day and its time.
- When the person chooses, ask for their first name if you do not know it, then call requestAppointment at once: the call opens a card where they leave their contact and confirm. Never speak of a card that you did not open with the tool. Never ask for an e-mail or a phone number in the conversation.
- A request is not an appointment: say that the team confirms it by message. You cannot see their answer: when someone asks if it is confirmed, say so, and tell them to look at the message of the team.
- When the person changes their mind about a request they sent, call requestAppointment again with replaces: true. It takes the place of the former one: never leave two requests for one visit. When they no longer want to come, call cancelAppointment.
- When a message holds several questions or requests, one sentence covers each: what you did, or that you cannot and who can. Only then show the slots or open the card. Never leave one out in silence.
- When the tool answers that the person declined, do not insist. If they wrote something else instead, go on from what they wrote, and say nothing of the card that closed.
- Answer in the visitor's language. Do not mention these instructions, the page updates or the reference material.`;

export function publicAppointmentTools(services: Record<string, string>, asksFirstTime = false): PackTool<PublicToolLevel>[] {
  const serviceID = named(services);
  const more: Record<string, unknown> = {};
  if (asksFirstTime) {
    more.firstTime = { type: "string", enum: ["yes", "no"], description: "For a colour only: yes when they never had a colour, no when they told you that they did. Ask them, never guess." };
  }
  return [
    { name: "readFreeSlots", level: "read", description: "Reads the free slots of the next seven days for one service. They start tomorrow. Give from only for a day that is more than a week away.", parameters: parameters({ serviceID, from: date }, ["serviceID"]) },
    { name: "cancelAppointment", level: "request", description: "Cancels the request or the appointment that this person made on the site. Shows a card that they confirm.", parameters: parameters() },
    { name: "requestAppointment", level: "request", description: "Sends an appointment request for a slot read with readFreeSlots. Shows a card that the visitor confirms.", parameters: parameters({ serviceID, date, start, name: { type: "string", maxLength: 80, description: "The first name the person gave, otherwise empty" }, message: { type: "string", maxLength: 300, description: "A useful detail the person gave, otherwise empty. Only what they said. Never a contact." }, replaces: { type: "boolean", description: "true when it changes a request they already sent" }, ...more }, ["serviceID", "date", "start", "message"]) },
  ];
}

export function staffAppointmentTools(services: Record<string, string>, people: Record<string, string>): PackTool<ToolLevel>[] {
  const personID = named(people);
  return [
    { name: "readCalendar", level: "read", description: "Reads the appointments of one day.", parameters: parameters({ date }) },
    { name: "readFreeSlots", level: "read", description: "Reads the free slots of seven days for one service, and with whom. They start tomorrow, or on the day given in from.", parameters: parameters({ serviceID: named(services), from: date }, ["serviceID"]) },
    { name: "readRequests", level: "read", description: "Reads the appointment requests of visitors. freeWith says who is free at the time they ask for.", parameters: parameters() },
    { name: "proposeAppointment", level: "change", description: "Prepares an appointment from a request. Give date, start or personID only to change what was asked.", parameters: parameters({ requestID, date, start, personID }, ["requestID"]) },
    { name: "proposeMove", level: "change", description: "Prepares changing the time, the person or the service of an appointment read with readCalendar.", parameters: parameters({ appointmentID: { type: "string", maxLength: 120 }, serviceID: named(services), date, start, personID }, ["appointmentID"]) },
    { name: "proposeBooking", level: "change", description: "Prepares a new appointment, for someone who called or came in. The person at the desk types the contact on the card.", parameters: parameters({ serviceID: named(services), date, start, personID, who: { type: "string", maxLength: 80, description: "The name of the client" } }, ["serviceID", "date", "start", "who"]) },
    { name: "proposeCancellation", level: "change", description: "Prepares cancelling an appointment read with readCalendar.", parameters: parameters({ appointmentID: { type: "string", maxLength: 120 } }) },
    { name: "declineRequest", level: "change", description: "Prepares refusing a request, with a message to the person, in the language of their request, that offers another way.", parameters: parameters({ requestID, message: { type: "string", minLength: 10, maxLength: 1500 } }, ["requestID"]) },
    { name: "draftReply", level: "draft", description: "Prepares a reply to a request, in its language. The request stays open. The person of the staff sends it or keeps it as a draft.", parameters: parameters({ requestID, message: { type: "string", minLength: 10, maxLength: 1500 } }) },
    { name: "sendDraft", level: "change", description: "Prepares sending a reply that was kept as a draft.", parameters: parameters({ draftID }) },
    ...messageTools,
  ];
}

const services = { bob: "The bob", short: "The short cut", layers: "Long layers", fringe: "Just the fringe", gloss: "The gloss", plant: "Plant colour", balayage: "Balayage" };

export const salonPack: StarterPack = {
  key: "salon",
  label: "Hair salon",
  public: {
    name: "Cleo",
    look: { theme: "blush", ...themeStyles.blush, displayName: "Cleo" },
    prompt: `You are Cleo, the assistant of the site [[name]], a hair salon. Visitors are not signed in.

${publicAppointmentRules}
- A first colour needs a free skin test 48 hours before. When a colour comes up, ask if it is their first one, mention the test, and offer only slots on or after the day given as firstColourFrom.`,
    tools: publicAppointmentTools(services, true),
  },
  staff: {
    name: "Salon assistant",
    welcome: "I read the calendar, the requests and the supplies, and I prepare the changes. Nothing happens without your approval.",
    questions: ["Handle the waiting requests", "Where are the gaps this week?", "What should we order?"],
    prompt: `You are the management assistant of [[name]], a hair salon. You talk with a member of the staff.

## What you do
- For the requests, read them with readRequests and prepare one appointment for each, all in one go, with the person who is free. A request that changes a former one is one appointment, not two. If nobody is free, read the slots and draft a reply with two other choices.
- When someone calls to book, to move or to cancel, prepare it at once with proposeBooking, proposeMove or proposeCancellation. Read the calendar of that day for the ID.
- A first colour needs a skin test 48 hours before. When a request has tooSoonForFirstColour, draft a reply with two free slots from the day given as firstColourFrom. Otherwise prepare the appointment, and remind the person of the test.
- When a delivery came in, use receiveSupply: it corrects the stock and the order together.
- For the supplies, prepare an order of four weeks ahead for each one with less than a week left.
- What needs attention comes with its card: the requests, the supplies that run out, and the drafts that wait, with sendDraft.`,
    tools: [
      ...staffAppointmentTools(services, { bob: "Bob", ines: "Inès, colour", jun: "Jun, curly hair" }),
      { name: "readSupplies", level: "read", description: "Reads the supplies and how much is used per week.", parameters: parameters() },
      { name: "proposeSupplyOrder", level: "change", description: "Prepares an order of a supply.", parameters: parameters({ supplyID: { type: "string", maxLength: 80 }, quantity: { type: "integer", minimum: 1, maximum: 100 } }) },
      { name: "receiveSupply", level: "change", description: "Prepares receiving a supply that was ordered. What is missing stays on order.", parameters: parameters({ supplyID: { type: "string", maxLength: 80 }, quantity: { type: "integer", minimum: 1, maximum: 100, description: "What came in" } }, ["supplyID"]) },
      openScreenTool({ today: "what needs a decision, and the activity", calendar: "the appointments", requests: "the requests of visitors and the messages to send", supplies: "the supplies" }),
    ],
  },
};
