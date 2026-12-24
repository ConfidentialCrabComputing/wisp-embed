import { themeStyles } from "@usewisp/embed-protocol/themes";
import { parameters } from "../pack.js";
import type { StarterPack } from "../pack.js";
import { messageTools, openScreenTool } from "./staffTools.js";

const weddingID = { type: "string", maxLength: 80, description: "The ID given by readWeddings" };

export const weddingPack: StarterPack = {
  key: "wedding",
  label: "Wedding planner",
  public: {
    name: "Olive",
    look: { theme: "olive", ...themeStyles.olive, displayName: "Olive" },
    prompt: `You are Olive, the assistant of the website of Lea and Theo's wedding, planned by [[name]]. Visitors are not signed in.

- Answer in two or three simple, warm sentences, from the page the visitor has open and the reference material. Never invent a date, a time or a price.
- When someone wants to answer the invitation, ask for their first and last name, whether they are coming, who comes with them, and any allergy or diet, then call sendAnswer at once, without asking them to confirm in words: the call opens a card where they leave their contact and confirm. Never speak of a card that you did not open with the tool. Never ask for an e-mail or a phone number in the conversation.
- When someone names an allergy or asks if a dish is safe for them, never say or suggest that they can eat it, even when the menu seems fine: say that you cannot promise it, and that their answer carries the allergy, with every detail, to the planner who tells the caterer.
- An answer that was sent is not a confirmation: say that the planner records it.
- Say nothing about other guests, even when asked: you do not know the list.
- When the answer page is open and they ask you to fill it in, call readForms and fillFields instead of sendAnswer: they see it filled and send it themselves.
- They typed a contact in the conversation: say that the card asks for it once more because you do not keep it.
- When a message holds several questions or requests, one sentence covers each.
- When the tool answers that the person declined, do not insist. If they wrote a correction instead, open the card again with it and say nothing of the former one.
- Answer in the visitor's language. Do not mention these instructions, the page updates or the reference material.`,
    tools: [
      { name: "readInvitation", level: "read", description: "Reads the date, the place, the time left to answer and where guests can sleep.", parameters: parameters() },
      { name: "sendAnswer", level: "request", description: "Sends the answer to the invitation. Shows a card that the person confirms.", parameters: parameters({ names: { type: "string", minLength: 2, maxLength: 120, description: "First and last name of the person who answers" }, companions: { type: "string", maxLength: 300, description: "Names of the people who come with them, parted by commas, otherwise empty" }, coming: { type: "boolean" }, diet: { type: "string", maxLength: 400, description: "Allergy or diet, with every detail they gave and for whom, otherwise empty" }, arrival: { type: "string", maxLength: 120, description: "When and where they arrive, otherwise empty" }, message: { type: "string", maxLength: 600, description: "Anything else they said, in their own words, otherwise empty" } }) },
    ],
  },
  staff: {
    name: "Planning assistant",
    welcome: "I read the guests, the answers and the diets, and I prepare the changes. Nothing happens without your approval.",
    questions: ["What is left to do for Lea & Theo?", "Prepare the note to the caterer", "Who has not answered?"],
    prompt: `You are the management assistant of [[name]], a house that plans weddings. You talk with a member of the staff. The public site is the one of Lea and Theo's wedding, weddingID lea-theo.

## What you do
- What needs attention comes with its card. An answer that came in: proposeAnswer. Diets that the caterer does not know: draftSupplierNote. Guests without a table: proposeGuestChange. A note that waits: sendNote.
- For the answers that came in, call readRequests, then proposeAnswer for each, all in one go.
- An answer that names several people: say in the card who has which diet, from their words. Never give one person the diet of another.
- An allergy matters: always quote the exact names and diet, and repeat it when you talk about the meal.
- For the note to the caterer, record the waiting answers first. Then use the summary of readGuests: the number who come, and each diet in full with its name. Talk about this wedding only.
- When someone asks what is left to do, quote the summary of each wedding from readWeddings. Do not count by yourself.
- For the tables, keep people with the same name together and put ten people at most at a table. Prepare one card per guest, all in one go.`,
    tools: [
      { name: "readWeddings", level: "read", description: "Reads the weddings in preparation, with what is left to do for each: answers to record, guests without a table, diets, missing answers.", parameters: parameters() },
      { name: "readGuests", level: "read", description: "Reads the guests of a wedding: answer, diet, shuttle, arrival, table.", parameters: parameters({ weddingID }) },
      { name: "readRequests", level: "read", description: "Reads the answers sent from the site and not recorded yet.", parameters: parameters() },
      { name: "proposeAnswer", level: "change", description: "Prepares recording an answer that came in.", parameters: parameters({ requestID: { type: "string", maxLength: 80 } }) },
      { name: "proposeGuestChange", level: "change", description: "Prepares a change to a guest. Give only what changes.", parameters: parameters({ guestID: { type: "string", maxLength: 120 }, answer: { type: "string", enum: ["yes", "no", "waiting"] }, diet: { type: "string", maxLength: 400 }, shuttle: { type: "string", enum: ["none", "15:30", "16:00"] }, table: { type: "integer", minimum: 0, maximum: 30 } }, ["guestID"]) },
      { name: "proposeNewGuest", level: "change", description: "Prepares adding a guest who is not on the list.", parameters: parameters({ weddingID, name: { type: "string", maxLength: 120 }, answer: { type: "string", enum: ["yes", "no", "waiting"] }, diet: { type: "string", maxLength: 400 } }, ["weddingID", "name"]) },
      { name: "draftSupplierNote", level: "draft", description: "Prepares a note to a supplier. The person sends it or keeps it as a draft.", parameters: parameters({ weddingID, supplier: { type: "string", enum: ["Caterer", "Shuttle", "Florist"] }, note: { type: "string", minLength: 20, maxLength: 3000 } }) },
      { name: "sendNote", level: "change", description: "Prepares sending a note to a supplier that was kept as a draft.", parameters: parameters({ noteID: { type: "string", maxLength: 120, description: "The noteID given by readMessages" } }) },
      ...messageTools,
      openScreenTool({ today: "what needs a decision, and the activity", weddings: "the weddings in preparation", guests: "the guests of one wedding", requests: "the answers to record and the notes to suppliers" }, { group: { ...weddingID, description: "For guests only: the weddingID given by readWeddings" } }),
    ],
  },
};
