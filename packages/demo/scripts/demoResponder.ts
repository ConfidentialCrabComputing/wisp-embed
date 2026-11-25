import { randomUUID } from "node:crypto";
import { toolOutcomeSchema } from "@wisp-embed/protocol/toolResult";
import type { ToolOutcome } from "@wisp-embed/protocol/toolResult";
import type { Frame } from "../../service/tests/helpers/fakeStreams.js";
import {
  lastQuestion,
  tailBlock,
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
  invoiceList,
  invoiceNumberIn,
  isGreeting,
  mostOverdue,
  nothingOverdue,
  reminderDeclined,
  reminderFailed,
  reminderSent,
  reminderUnknown,
  statusAskedIn,
  titleOf,
  wantsInvoices,
  wantsReminder,
} from "./demoReplies.js";
import type { Passage } from "./demoReplies.js";

interface RoundResult {
  name: string;
  arguments: Record<string, unknown>;
  outcome: ToolOutcome;
}

function streamed(text: string): Frame[] {
  return textReply(...(text.match(/\S+\s*/g) ?? [text]));
}

function toolCall(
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

function lastRound(request: ChatRequest): RoundResult[] {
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
  if (!wantsReminder(lastQuestion(request))) {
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
  const question = lastQuestion(request);
  if (wantsReminder(question)) {
    const invoiceNumber = invoiceNumberIn(question);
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
