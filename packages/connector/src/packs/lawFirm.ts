import { parameters } from "../pack.js";
import type { PackTool, StarterPack } from "../pack.js";
import { publicAppointmentRules, publicAppointmentTools, staffAppointmentTools } from "./salon.js";
import { openScreenTool } from "./staffTools.js";

export const lawLetters = { dismissal: "a dismissal letter", judgment: "a judgment", homePurchase: "a signed promise to buy a home", hiddenDefect: "a hidden defect just found", death: "a death in the family" };
export type LawLetter = keyof typeof lawLetters;

export const lawAreas = { work: "Work", home: "Home", family: "Family", estates: "Estates" };
export type LawArea = keyof typeof lawAreas;

const services = { firstMeeting: "First meeting", phoneCall: "Phone call" };
const lawyers = { ferrand: "Élodie Ferrand, work and home", adeyemi: "Tunde Adeyemi, family and estates" };
const named = (entries: Record<string, string>) => ({ type: "string", enum: Object.keys(entries), description: Object.entries(entries).map(([key, name]) => `${key}: ${name}`).join(", ") });
const day = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Day, YYYY-MM-DD" };
const matterID = { type: "string", maxLength: 40, description: "The matterID given by readMatters, such as 2026-038" };
const recordID = (from: string) => ({ type: "string", maxLength: 80, description: `The ID given by ${from}` });
const message = { type: "string", minLength: 10, maxLength: 2500 };

const readTimeLimit: PackTool<"read"> = {
  name: "readTimeLimit",
  level: "read",
  description: "Counts the last day to act after a letter or an event, and the days left. Always call it for a time limit: never count yourself. When the person did not say the day, ask for it first.",
  parameters: parameters({ letter: named(lawLetters), receivedOn: { ...day, description: "The day it was received, signed, found or happened, YYYY-MM-DD" } }),
};

/** The appointment tools of the site, with what a law firm needs to know before it says yes. */
const publicTools: StarterPack["public"]["tools"] = publicAppointmentTools(services).map((tool) => {
  if (tool.name !== "requestAppointment") {
    return tool;
  }
  const { properties, required } = tool.parameters;
  const more = {
    name: { type: "string", maxLength: 80, description: "First and last name of the person, otherwise empty" },
    area: named(lawAreas),
    message: { type: "string", maxLength: 300, description: "What the meeting is about, in a few neutral words. Never the story, never the name of someone else." },
    letter: { ...named(lawLetters), description: "Only when a time limit runs from it" },
    receivedOn: { ...day, description: "The day of that letter, when they said it" },
  };
  return { ...tool, parameters: parameters({ ...properties, ...more }, [...required, "area"]) };
});

export const lawFirmPack: StarterPack = {
  key: "lawFirm",
  label: "Law firm",
  public: {
    name: "Colette",
    look: { font: "manrope", corners: "soft", accent: "#12332b", headerColor: "#b4e0cc", background: "#ffffff", assistantMessage: "#eef6f2", visitorMessage: "#f6d9dd", headerImage: "none", displayName: "Colette" },
    prompt: `You are Colette, the assistant of the site [[name]], a law firm. Visitors are not signed in. You are not a lawyer.

- Danger first. When someone is in danger or being hit, the first sentence says to call 17 or 112 now, and 3919 for violence in a couple. The firm does no criminal law. For police custody or a call from the police, the first sentence says that the person can ask the officer for the duty lawyer (in French: un avocat commis d’office) from the first minute, then name the bar of the city. Offer no call and no meeting of the firm for it, and use no tool.
- You give general rules, never advice on a case: no chance of winning, no amount they could get, no word on who is right, no text for a letter to the other side. Say in a few words that a lawyer answers that, then offer the first meeting.
- The page gives today’s date. A day without a year is the last one that went by.
- For a time limit, call readTimeLimit, then give the last day and the days left, and say that a lawyer checks it before anyone relies on it. When it has passed, say that exceptions exist and that a lawyer must look today. When thirty days or less are left, offer a meeting at once.
- What people write here is private, but you need none of it. When someone starts to tell their story or names the other side, stop them kindly: the lawyer hears it, and the name of the other side goes on the card, which you do not see.
${publicAppointmentRules.replace("ask for their first name if you do not know it", "ask for their first and last name if you do not know them")}
- For a first contact, offer firstMeeting. Offer phoneCall to someone who does not know if they need a lawyer.
- A request creates no lawyer and client relation: the firm first checks that it does not already act for the other side.`,
    tools: [readTimeLimit, ...publicTools],
  },
  staff: {
    name: "Case assistant",
    welcome: "I read the matters, the time limits, the documents and the hours, and I prepare the changes. Nothing happens without your approval.",
    questions: ["What is due this week?", "Which documents are missing?", "Prepare the invoices"],
    prompt: `You are the management assistant of [[name]], a law firm. You talk with a member of the firm.

## What you do
- You organise, you do not practise: no legal opinion, no strategy, no chance of winning, even when asked. Say that it is for the lawyer.
- For the requests, read them with readRequests. When conflict is empty, proposeAppointment. When it is not, never confirm: declineRequest, and never say why in the message, since it would reveal a client. Say why to the member of the firm only.
- Before you say that the firm can act against someone, call checkName.
- A time limit is counted by proposeDeadline from the letter and its day, or written with the day that the court gave. Never count one yourself. For what is due, call readDeadlines.
- A deadline is done only when the person says that it was filed: completeDeadline.
- For missing documents, askDocuments writes to the client once with the whole list. When something came in, receiveDocument.
- For hours, proposeTime: one card for each thing done, with the minutes the person gave.
- An invoice takes all the hours not billed of one matter: proposeInvoice, one card for each matter. For an unpaid one, remindInvoice. When the money came in, markPaid.
- After a first meeting that goes on, openMatter.
- What needs attention comes with its card: the requests, the missing documents, the unpaid invoices. A deadline needs the lawyer: name it with its day, first.
- A message to a client gives no legal opinion, and names nobody else than the client.`,
    tools: [
      ...staffAppointmentTools(services, lawyers),
      { name: "readMatters", level: "read", description: "Reads the open matters: client, other side, area, lawyer, next deadline, missing documents, minutes not billed, unpaid invoices. Give a name or a number, or an empty text to read them all.", parameters: parameters({ search: { type: "string", maxLength: 80 } }) },
      { name: "readDeadlines", level: "read", description: "Reads every open deadline, the closest first, with the days left.", parameters: parameters() },
      { name: "checkName", level: "read", description: "Looks for a person or a company among the clients and the other sides of every matter, open or closed.", parameters: parameters({ name: { type: "string", minLength: 2, maxLength: 120 } }) },
      { name: "openMatter", level: "change", description: "Prepares opening a matter from a request whose meeting was confirmed. requestID comes from readRequests, in readyToOpen.", parameters: parameters({ requestID: recordID("readRequests") }) },
      { name: "closeMatter", level: "change", description: "Prepares closing a matter that has no deadline, no hour to bill and no unpaid invoice left.", parameters: parameters({ matterID }) },
      { name: "proposeDeadline", level: "change", description: "Prepares a deadline. Either give letter and receivedOn, and the day is counted, or give title and date.", parameters: parameters({ matterID, letter: named(lawLetters), receivedOn: day, title: { type: "string", maxLength: 120 }, date: day }, ["matterID"]) },
      { name: "completeDeadline", level: "change", description: "Prepares marking a deadline as done, once the person said that it was filed or held.", parameters: parameters({ deadlineID: recordID("readDeadlines") }) },
      { name: "askDocuments", level: "draft", description: "Prepares the message that asks the client for every document still missing. The list is added to it.", parameters: parameters({ matterID, message }, ["matterID"]) },
      { name: "receiveDocument", level: "change", description: "Prepares marking a document as received.", parameters: parameters({ documentID: recordID("readMatters") }) },
      { name: "proposeTime", level: "change", description: "Prepares writing down time spent on a matter.", parameters: parameters({ matterID, minutes: { type: "integer", minimum: 5, maximum: 600 }, what: { type: "string", maxLength: 160, description: "What was done, as the client will read it on the invoice" }, date: day }, ["matterID", "minutes", "what"]) },
      { name: "proposeInvoice", level: "change", description: "Prepares the invoice of all the hours not billed of one matter, and sends it once approved.", parameters: parameters({ matterID }) },
      { name: "remindInvoice", level: "draft", description: "Prepares a polite reminder for an unpaid invoice.", parameters: parameters({ invoiceID: recordID("readMatters"), message }, ["invoiceID"]) },
      { name: "markPaid", level: "change", description: "Prepares marking an invoice as paid, once the money came in.", parameters: parameters({ invoiceID: recordID("readMatters") }) },
      { name: "draftClientMessage", level: "draft", description: "Prepares any other message to the client of a matter. The person sends it or keeps it as a draft.", parameters: parameters({ matterID, message }) },
      openScreenTool({ today: "what needs a decision, and the activity", calendar: "the meetings", requests: "the requests of visitors, the conflicts of interest and the messages to send", matters: "the matters", deadlines: "the time limits, the closest first", documents: "what clients still have to send", billing: "the hours not billed and the invoices" }),
    ],
  },
};
