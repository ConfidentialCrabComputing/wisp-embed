import { randomUUID } from "node:crypto";
import { toolOutcomeSchema } from "@usewisp/embed-protocol/toolResult";
import type { ToolOutcome } from "@usewisp/embed-protocol/toolResult";
import type { Frame } from "../../service/tests/helpers/fakeStreams.js";
import {
  textReply,
  toolCallReply,
  unframed,
} from "../../service/tests/helpers/tools.js";
import type { ChatRequest } from "../../service/tests/helpers/tools.js";
import {
  findInvoicesTool,
  sendPaymentReminderTool,
} from "../src/clientTools.js";
import type {
  InvoiceStatusFilter,
  InvoiceSummary,
  ReminderReceipt,
} from "../src/clientTools.js";
import { demoUser } from "../src/demoUser.js";
import {
  fallback,
  greeting,
  groundedAnswer,
  imagesReceived,
  invoiceList,
  invoiceNumberIn,
  isGreeting,
  mostOverdue,
  nothingOverdue,
  refersToPage,
  reminderDeclined,
  reminderFailed,
  reminderSent,
  reminderUnknown,
  statusAskedIn,
  titleOf,
  viewedAnswer,
  wantsInvoices,
  wantsReminder,
} from "./demoReplies.js";
import type { Passage } from "./demoReplies.js";

export interface RoundResult {
  name: string;
  arguments: Record<string, unknown>;
  outcome: ToolOutcome;
}

interface UserMessage {
  text: string;
  images: number;
}

const timeStamp = /^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\] ?/;
const browserUpdate =
  /Update from the End User's browser:\n<third-party-content>\n([\s\S]*?)\n<\/third-party-content>/g;

const tailOpening = "<system-reminder>";

function isTail(content: unknown): content is string {
  return typeof content === "string" && content.startsWith(tailOpening);
}

function tailBlock(request: ChatRequest): string {
  const content: unknown = request.messages.find(
    (message) => message.role === "user" && isTail(message.content),
  )?.content;
  if (isTail(content)) {
    return content;
  }
  return "";
}

/*
 * The End User's last message. A message with images arrives as content
 * parts: its stamped text first, then each image as a data URL between the
 * text parts of a third-party frame.
 */
export function lastMessage(request: ChatRequest): UserMessage {
  const message = request.messages.findLast(
    (candidate) => candidate.role === "user" && !isTail(candidate.content),
  );
  const content: unknown = message?.content;
  if (!Array.isArray(content)) {
    return { text: String(content ?? "").replace(timeStamp, ""), images: 0 };
  }
  const parts = content as { type: string; text?: string }[];
  return {
    text: (parts[0]?.text ?? "").replace(timeStamp, ""),
    images: parts.filter((part) => part.type === "image_url").length,
  };
}

function viewedInvoice(request: ChatRequest): string | undefined {
  return [...tailBlock(request).matchAll(browserUpdate)].at(-1)?.[1];
}

export function streamed(text: string): Frame[] {
  return textReply(...(text.match(/\S+\s*/g) ?? [text]));
}

export function toolCall(
  name: string,
  args: Record<string, unknown>,
  text = "",
): Frame[] {
  return toolCallReply(
    [
      {
        callID: `call_${randomUUID().slice(0, 12)}`,
        name,
        parts: [JSON.stringify(args)],
      },
    ],
    "tool_calls",
    text,
  );
}

function firstName(request: ChatRequest): string {
  const variables =
    /Prompt Variables of this conversation, as JSON: (\{.*\})/.exec(
      tailBlock(request),
    );
  if (!variables?.[1]) {
    return demoUser.firstName;
  }
  const parsed = JSON.parse(variables[1]) as Record<string, string>;
  return parsed.firstName || demoUser.firstName;
}

function passagesOf(request: ChatRequest): Passage[] {
  const block =
    /Reference material[^\n]*\n<third-party-content>\n([\s\S]*?)\n<\/third-party-content>/.exec(
      tailBlock(request),
    );
  if (!block?.[1]) {
    return [];
  }
  return block[1]
    .split(/^\[\d+\] /m)
    .filter((part) => part.trim().length > 0)
    .map((part) => {
      const [label = "", ...text] = part.split("\n");
      return { label, text: text.join("\n") };
    });
}

export function lastRound(request: ChatRequest): RoundResult[] {
  const start = request.messages.findLastIndex(
    (message) =>
      message.role === "assistant" && (message.tool_calls?.length ?? 0) > 0,
  );
  const calls = request.messages[start]?.tool_calls ?? [];
  const outcomes = request.messages
    .slice(start + 1)
    .filter((message) => message.role === "tool");
  return calls.map((call, index) => ({
    name: call.function.name,
    arguments: JSON.parse(call.function.arguments || "{}") as Record<
      string,
      unknown
    >,
    outcome: toolOutcomeSchema.parse(
      JSON.parse(unframed(outcomes[index]?.content ?? null)),
    ),
  }));
}

function invoicesAnswered(request: ChatRequest, round: RoundResult): Frame[] {
  const status = String(round.arguments.status) as InvoiceStatusFilter;
  if (round.outcome.status !== "ok") {
    return streamed(
      `I couldn't read your invoices just now: ${round.outcome.message}`,
    );
  }
  const invoices = (round.outcome.result as unknown as { invoices: InvoiceSummary[] })
    .invoices;
  if (!wantsReminder(lastMessage(request).text)) {
    return streamed(invoiceList(status, invoices));
  }
  const oldest = mostOverdue(invoices);
  if (!oldest) {
    return streamed(nothingOverdue);
  }
  return toolCall(
    sendPaymentReminderTool,
    { invoiceNumber: oldest.number },
    `The oldest overdue invoice is ${oldest.number} from ${oldest.client}. I'll prepare a reminder for you to approve. `,
  );
}

function reminderAnswered(round: RoundResult): Frame[] {
  const invoiceNumber = String(round.arguments.invoiceNumber);
  if (round.outcome.status === "ok") {
    return streamed(
      reminderSent(round.outcome.result as unknown as ReminderReceipt),
    );
  }
  if (round.outcome.status === "declined") {
    return streamed(reminderDeclined(invoiceNumber));
  }
  if (round.outcome.status === "error") {
    return streamed(reminderFailed(invoiceNumber, round.outcome.message));
  }
  return streamed(reminderUnknown(invoiceNumber));
}

function afterResults(request: ChatRequest): Frame[] {
  const [round] = lastRound(request);
  if (round?.name === findInvoicesTool) {
    return invoicesAnswered(request, round);
  }
  if (round?.name === sendPaymentReminderTool) {
    return reminderAnswered(round);
  }
  return streamed(fallback);
}

/*
 * Plays the model for the local demo: deterministic, keyword-driven answers.
 * A results Turn is answered from the round it closes; a message Turn picks
 * a reminder, an invoice lookup, a greeting, then the best Knowledge Base
 * passage the service retrieved, and otherwise admits it does not know.
 */
export function demoResponder(request: ChatRequest): Frame[] {
  if (request.messages.at(-1)?.role === "tool") {
    return afterResults(request);
  }
  const { text: question, images } = lastMessage(request);
  if (images > 0) {
    return streamed(imagesReceived(images));
  }
  const viewed = viewedInvoice(request);
  let onPage: string | undefined;
  if (viewed && refersToPage(question)) {
    onPage = invoiceNumberIn(viewed);
  }
  if (wantsReminder(question)) {
    const invoiceNumber = invoiceNumberIn(question) ?? onPage;
    if (invoiceNumber) {
      return toolCall(
        sendPaymentReminderTool,
        { invoiceNumber },
        `I'll prepare a reminder for ${invoiceNumber}. Please confirm it on the card. `,
      );
    }
    return toolCall(
      findInvoicesTool,
      { status: "overdue" },
      "Let me find your oldest overdue invoice first. ",
    );
  }
  if (onPage && viewed) {
    return streamed(viewedAnswer(viewed));
  }
  if (wantsInvoices(question)) {
    return toolCall(findInvoicesTool, { status: statusAskedIn(question) });
  }
  if (isGreeting(question)) {
    return streamed(greeting(firstName(request)));
  }
  const [best] = passagesOf(request);
  if (best) {
    return streamed(groundedAnswer(best));
  }
  return streamed(fallback);
}

export function demoTitle(request: ChatRequest): string {
  const opening = request.messages.at(-1)?.content ?? "";
  const [, question = "", answer = ""] =
    /^User: ([\s\S]*?)\nAssistant: ([\s\S]*)$/.exec(opening) ?? [];
  return titleOf(question, answer);
}
