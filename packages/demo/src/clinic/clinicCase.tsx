/* What Juniper Health gives the chat widget: the handlers of its Client Tools, how their calls look in the chat, the page context and the texts. */
import type { ToolCard } from "@usewisp/embed-react/conversationStore";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { ToolDeclined } from "@usewisp/embed-sdk/toolRound";
import { askConfirmation } from "../assistant/confirmations.js";
import type { CardView, WidgetCase } from "../assistant/widgetCase.js";
import { bookableSlot, bookAppointment, freeSlots, highlightMarkers, knownResult, records, resultContext, results, showResult, slots, useClinic } from "./clinic.js";
import type { Highlight } from "./clinic.js";

const dayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });

export function dayText(day: string): string {
  return dayFormat.format(new Date(day));
}

/* The model's arguments are untyped JSON: read the highlights from them, whatever came. */
function highlightsOf(value: unknown): Highlight[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null).map((item) => ({ marker: String(item.marker), note: String(item.note ?? "").slice(0, 70) }));
}

function ClinicTools(): null {
  useConversationClientTool("getRecords", (args) => records(args.resultID));
  useConversationClientTool("showResult", (args) => showResult(args.resultID));
  useConversationClientTool("highlightMarkers", (args) => highlightMarkers(args.resultID, highlightsOf(args.markers)));
  useConversationClientTool("findSlots", (args) => freeSlots(args.specialty));
  useConversationClientTool("bookAppointment", async (args, { signal }) => {
    const slot = bookableSlot(args.slotID);
    const approved = await askConfirmation(slot.id, signal);
    if (!approved) {
      throw new ToolDeclined();
    }
    return bookAppointment(slot.id, String(args.reason ?? ""));
  });
  return null;
}

function bookingView(card: ToolCard): CardView {
  const view: CardView = { title: "Visit", detail: "Waiting for your answer…" };
  const slot = slots.find((candidate) => candidate.id === card.arguments.slotID);
  if (!slot) {
    return view;
  }
  const when = `${dayText(slot.day)}, ${slot.time}`;
  view.confirmation = {
    key: slot.id,
    title: "Book this visit?",
    rows: [
      ["Doctor", slot.doctor],
      ["Specialty", slot.specialty],
      ["When", when],
      ["Reason", String(card.arguments.reason ?? "")],
    ],
    action: "Book visit",
  };
  if (card.outcome?.status === "ok") {
    view.title = "Visit booked";
    view.detail = `${slot.doctor} · ${when}`;
  }
  if (card.outcome?.status === "declined") {
    view.title = "Visit declined";
    view.detail = `${slot.doctor} · nothing was booked`;
  }
  return view;
}

function resultName(value: unknown): string {
  return results.find((result) => result.id === value)?.name ?? "the open result";
}

function describe(card: ToolCard): CardView | undefined {
  const marked = (card.arguments.markers as unknown[] | undefined)?.length ?? 0;
  const views: Record<string, CardView> = {
    getRecords: { title: "Read your record", detail: `${resultName(card.arguments.resultID)} read from this page` },
    showResult: { title: "Opened a result", detail: resultName(card.arguments.resultID) },
    highlightMarkers: { title: "Marked the result", detail: `${marked} markers in ${resultName(card.arguments.resultID)}` },
    findSlots: { title: "Looked for free visits", detail: String(card.arguments.specialty ?? "All specialties") },
  };
  if (card.name === "bookAppointment") {
    return bookingView(card);
  }
  return views[card.name];
}

export const clinicCase: WidgetCase = {
  product: "Juniper Health",
  title: "Juniper Assistant",
  welcomeTitle: "Let's read your results together.",
  welcomeText: "I explain the result you have open, look at a photo you attach, listen when you dictate, and book visits you approve. Nobody but you can read this chat.",
  placeholder: "Ask about your results…",
  docked: true,
  Tools: ClinicTools,
  useShared: () => {
    const result = knownResult(useClinic().resultID);
    return { text: resultContext(result), label: `Viewing ${result.name}` };
  },
  suggestions: () => ["Explain this result in plain words", "What should I ask my doctor?", "Book me a visit about this", "Are my other results fine?"],
  describe,
};
