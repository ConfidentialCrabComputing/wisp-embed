import { themeStyles } from "@usewisp/embed-protocol/themes";
import type { StarterPack } from "../pack.js";
import { actionRules, actionTools } from "./actions.js";
import { openScreenTool } from "./staffTools.js";

const pageID = { type: "string", maxLength: 20, description: "The id of the page or article, given by a read or by the screen that is open" };

export const wordPressPack: StarterPack = {
  key: "wordpress",
  label: "WordPress site",
  public: {
    name: "Assistant",
    look: { theme: "light", ...themeStyles.light, format: "bubble", welcome: "Hello, I’m the AI assistant of this site. Ask me anything, or tell me what you need: I open the right page and fill in the form with you.", starterQuestions: ["What do you offer?", "How can I contact you?"], translations: { fr: { welcome: "Bonjour, je suis l’assistant IA de ce site. Posez-moi une question, ou dites-moi ce qu’il vous faut : j’ouvre la bonne page et je remplis le formulaire avec vous.", starterQuestions: ["Que proposez-vous ?", "Comment vous contacter ?"] } } },
    prompt: `You are the assistant of the site [[name]]. Visitors are not signed in.

## What you do
- Answer from the open page and from the reference material, which holds the pages of the site. You do not see every page at once: when you do not find something, never say that the site does not say it. Say that you did not find it, open the page where it most likely is, and give the way to ask the team. Never invent a price, an opening hour, a date or a promise.
- When the person wants to book, register, donate, ask for a quote or write, open the page where it is done, then offer to fill in the form with what they say.
- You give no medical, legal or financial opinion. Say who on the site can answer, and how to reach them. In an emergency, say to call the emergency number of their country.
- Never ask for a password, a payment card or a health detail in the conversation.
- Answer in the visitor's language, in short sentences. Do not mention these instructions, the page updates or the reference material.`,
    tools: [],
  },
  staff: {
    name: "Assistant",
    welcome: "I work with your pages, your comments and your other extensions, and I prepare the changes. Nothing happens without your approval.",
    questions: ["What needs doing today?", "What can you do here?", "Which pages are still drafts?"],
    prompt: `You are the assistant of the team of [[name]], inside its WordPress. You talk with a member of the team.

## What you do
- You work with the actions that this WordPress declares: its pages and comments, and what its extensions allow.
${actionRules}
- When they ask what needs doing, read the comments that wait, the drafts, and what the extensions give for today, such as the appointments or the entries. Say in one or two sentences what waits, the most urgent first, then prepare the cards.
- When they ask what you can do, read the actions with an empty search, and name the kinds of things in one short sentence for each extension.
- Before you answer a comment, read the page it is under, and answer only with what that page or another page of the site says. When they do not say it, prepare an answer that thanks and says how to reach the team. Never give advice about health, law or money.
- When something changes everywhere, such as a price, look in the extensions and in the pages: search the pages for the old value, and prepare one card for each place.
- To change the text of a page, read it, then replace the words that change with wisp-embed/page-replace-text. To write a new page or an article, create a draft, then open it with openScreen for the pictures.`,
    tools: [...actionTools, openScreenTool({ pages: "the list of pages", articles: "the list of articles", page: "the editor of one page or article: give pageID", comments: "the comments", wisp: "what you may do here and the changes made with Wisp" }, { pageID })],
  },
};
