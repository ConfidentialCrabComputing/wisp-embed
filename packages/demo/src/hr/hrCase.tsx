/* What Fernhill People gives the chat widget: the handlers of its Client Tools, how their calls look in the chat, and the texts. */
import type { ToolCard } from "@usewisp/embed-react/conversationStore";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { ToolDeclined } from "@usewisp/embed-sdk/toolRound";
import { askConfirmation } from "../assistant/confirmations.js";
import type { CardView, WidgetCase } from "../assistant/widgetCase.js";
import { draftRequest, fileRequest, showPolicy, timeOff, workingDays } from "./hr.js";
import type { Person } from "./hr.js";
import { policies } from "./policies.js";

const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });

export function dayText(day: string): string {
  const date = new Date(`${day}T12:00:00`);
  if (Number.isNaN(date.getTime())) {
    return day;
  }
  return dayFormat.format(date);
}

function HrTools(): null {
  useConversationClientTool("getTimeOff", () => timeOff());
  useConversationClientTool("showPolicy", (args) => showPolicy(String(args.document)));
  useConversationClientTool("requestTimeOff", async (args, { signal }) => {
    const draft = draftRequest(args.firstDay, args.lastDay);
    const approved = await askConfirmation(`${draft.firstDay}:${draft.lastDay}`, signal);
    if (!approved) {
      throw new ToolDeclined();
    }
    return fileRequest(draft.firstDay, draft.lastDay, String(args.note ?? ""));
  });
  return null;
}

function requestView(card: ToolCard): CardView {
  const firstDay = String(card.arguments.firstDay ?? "");
  const lastDay = String(card.arguments.lastDay ?? "");
  const dates = `${dayText(firstDay)} – ${dayText(lastDay)}`;
  const view: CardView = {
    title: "Leave request",
    detail: `Waiting: ${dates}…`,
    confirmation: {
      key: `${firstDay}:${lastDay}`,
      title: "Ask for this leave?",
      rows: [
        ["From", dayText(firstDay)],
        ["To", dayText(lastDay)],
        ["Working days", String(workingDays(firstDay, lastDay))],
        ["Note", String(card.arguments.note ?? "")],
      ],
      action: "Send to manager",
    },
  };
  if (card.outcome?.status === "ok") {
    view.title = "Leave request sent";
    view.detail = `${dates} · waits for the manager`;
  }
  if (card.outcome?.status === "declined") {
    view.title = "Leave request declined";
    view.detail = `${dates} · nothing was filed`;
  }
  return view;
}

function describe(card: ToolCard): CardView | undefined {
  const page = policies.find((policy) => policy.id === card.arguments.document)?.title ?? "A handbook page";
  const views: Record<string, CardView> = {
    getTimeOff: { title: "Read your leave", detail: "Balance and requests read from this page" },
    showPolicy: { title: "Opened the handbook", detail: page },
  };
  if (card.name === "requestTimeOff") {
    return requestView(card);
  }
  return views[card.name];
}

/* The widget's texts name the person the page is signed in as. */
export function hrCase(person: Person): WidgetCase {
  return {
    product: "Fernhill People",
    title: "People Assistant",
    welcomeTitle: `Hi ${person.firstName}, ask me about Fernhill.`,
    welcomeText: "I answer from the company handbook for your office, your role and your time here, and I file leave requests you approve.",
    placeholder: "Ask about leave, remote work, expenses…",
    docked: true,
    Tools: HrTools,
    useShared: () => undefined,
    suggestions: () => ["How many days of leave do I get?", "Can I take two weeks off next month?", "Can I work from Spain for a month?", "Who approves a €900 expense of mine?"],
    describe,
  };
}
