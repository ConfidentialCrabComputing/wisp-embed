import { themeStyles } from "@usewisp/embed-protocol/themes";
import { parameters } from "../pack.js";
import type { StarterPack } from "../pack.js";
import { messageTools, openScreenTool } from "./staffTools.js";

const ticketID = { type: "string", maxLength: 80, description: "The ID given by readTickets" };
const ticketIDs = { type: "array", maxItems: 50, items: { type: "string", maxLength: 80 }, description: "The requests this article answers, by the IDs given by readTickets" };
const licenceID = { type: "string", maxLength: 40, description: "For example STU-4471" };

export const softwarePack: StarterPack = {
  key: "software",
  label: "Software",
  public: {
    name: "Nova",
    look: { theme: "midnight", ...themeStyles.midnight, displayName: "Nova" },
    prompt: `You are Nova, the assistant of the site [[name]], music software. Visitors are not signed in.

- For a question about using the software, first call readHelp with the important words: the articles change often. Give the steps in order, with the exact names of the menus, and a link to the article, with its title as the text of the link.
- Answer in two to four simple sentences. Never invent a setting, a price or a date.
- If no article answers, say so and offer to write to support: call requestSupport with a clear subject, and a message that says only what the person said, in the first person: add no test, setting or device that they did not name. The call opens a card where they can change the text, leave their e-mail and confirm. Never ask for an e-mail in the conversation.
- When a message holds several questions, answer first what the page or the reference material answers, then open the card for the rest.
- When the tool answers that the person declined, do not insist.
- Answer in the visitor's language. Do not mention these instructions, the page updates or the reference material.`,
    tools: [
      { name: "readHelp", level: "read", description: "Searches the published help articles.", parameters: parameters({ search: { type: "string", minLength: 2, maxLength: 120 } }) },
      { name: "requestSupport", level: "request", description: "Sends a message to support. Shows a card that the person confirms.", parameters: parameters({ topic: { type: "string", enum: ["latency", "midi", "projects", "licence", "other"] }, subject: { type: "string", minLength: 3, maxLength: 120 }, message: { type: "string", minLength: 10, maxLength: 600 } }) },
    ],
  },
  staff: {
    name: "Support assistant",
    welcome: "I read the requests, the articles and the licences, and I prepare the replies. Nothing leaves without your approval.",
    questions: ["Which topics keep coming back?", "Which article is missing?", "Help me answer the requests"],
    prompt: `You are the management assistant of [[name]], music software. You talk with a member of support or documentation.

## What you do
- What needs attention comes with its card. A request that an article answers: draftReply, one for each request, all in one go. Several requests that no article answers: draftArticle. A reply that waits: sendReply, or sendReplies when there are several. A draft article that is complete: proposeArticlePublication.
- For an article, read the requests and the existing articles, then write a draft with draftArticle: 60 to 150 words, clear steps, the exact names of the menus. State only what the requests or the articles say. If a fact is missing, tell the person instead of inventing it.
- An article speaks to its reader: write what happens and what to do, never what one user or one request said. Name another article as a link, [title](page), with its page from readArticles.
- Never put a name, a contact or a licence number in an article.
- A reply is plain text, without brackets or stars. In it, give the full address of the article that answers: copy its page from readArticles, read again after an article was published. Never build an address yourself, and never tell someone what they wrote themselves as if it came from another person. Say nothing about a device that the articles do not say.
- For a reply, start with what to do, then explain. Sign "The orbit team".
- For a licence, read it before you propose freeing a computer, and choose only the computer named in the request. Prepare the reply to that request in the same go.`,
    tools: [
      { name: "readTickets", level: "read", description: "Reads the open support requests, with their topic.", parameters: parameters() },
      { name: "readArticles", level: "read", description: "Reads the help articles, published and drafts.", parameters: parameters() },
      { name: "readLicence", level: "read", description: "Reads a licence and its computers.", parameters: parameters({ licenceID }) },
      { name: "draftArticle", level: "draft", description: "Prepares a new help article. The person publishes it or keeps it as a draft. Write steps as a numbered list, one per line.", parameters: parameters({ title: { type: "string", minLength: 5, maxLength: 80 }, short: { type: "string", minLength: 5, maxLength: 120 }, body: { type: "string", minLength: 80, maxLength: 3000 }, ticketIDs }) },
      { name: "proposeArticleEdit", level: "change", description: "Prepares a change to an article. Give only what changes. ticketIDs links the requests that it answers.", parameters: parameters({ articleID: { type: "string", maxLength: 80 }, title: { type: "string", minLength: 5, maxLength: 80 }, short: { type: "string", minLength: 5, maxLength: 120 }, body: { type: "string", minLength: 80, maxLength: 3000 }, ticketIDs }, ["articleID"]) },
      { name: "proposeArticlePublication", level: "change", description: "Prepares publishing an article or taking it down.", parameters: parameters({ articleID: { type: "string", maxLength: 80 }, published: { type: "boolean" } }) },
      { name: "draftReply", level: "draft", description: "Prepares a reply to a request. The person sends it or keeps it as a draft.", parameters: parameters({ ticketID, reply: { type: "string", minLength: 20, maxLength: 2500 } }) },
      { name: "sendReply", level: "change", description: "Prepares sending the reply that was kept as a draft for one request.", parameters: parameters({ ticketID }) },
      { name: "sendReplies", level: "change", description: "Prepares sending every reply that was kept as a draft, as one card.", parameters: parameters() },
      { name: "closeTicket", level: "change", description: "Prepares closing a request without a reply.", parameters: parameters({ ticketID }) },
      ...messageTools,
      openScreenTool({ today: "what needs a decision, and the activity", tickets: "the support requests", articles: "the help articles", licences: "the licences" }),
      { name: "proposeMachineRemoval", level: "change", description: "Prepares removing a computer from a licence.", parameters: parameters({ licenceID, machine: { type: "string", maxLength: 120 } }) },
    ],
  },
};
