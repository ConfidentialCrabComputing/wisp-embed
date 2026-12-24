import type { Route } from "./consoleRoutes.js";

interface PageSuggestions {
  intro: string;
  suggestions: string[];
}

const general: PageSuggestions = {
  intro:
    "Ask about your Assistants, API keys or usage, or ask me to open a page.",
  suggestions: ["Show this month's usage", "List my Assistants"],
};

export function pageSuggestions(route: Route): PageSuggestions {
  switch (route.view) {
    case "assistants":
      return {
        intro: "Create an Assistant, or change one of your Assistants.",
        suggestions: [
          "List my Assistants",
          "Create an Assistant that answers questions about orders",
        ],
      };
    case "instructions":
    case "knowledgeBase":
    case "settings":
      return {
        intro: "Check or change the Assistant that is open in the editor.",
        suggestions: [
          "Summarize this Assistant",
          "Suggest a clearer prompt for this Assistant",
        ],
      };
    case "apiKeys":
      return {
        intro: "Check the API keys of your Organization.",
        suggestions: ["List my API keys", "Which API keys were never used?"],
      };
    case "usage":
      return {
        intro: "Read the token usage of your Organization.",
        suggestions: [
          "Show this month's usage",
          "Which Assistant uses the most tokens?",
        ],
      };
    default:
      return general;
  }
}
