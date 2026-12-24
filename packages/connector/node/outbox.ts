import type { Attention } from "../src/contract.js";
import type { BoardView } from "../src/office/view.js";
import { BusinessRefusal, find, isoDate, rows, text } from "./business.js";
import type { Arguments, Business, Cell, Collections, PreparedChange, StoredRecord, Write } from "./business.js";
import type { Engine } from "./engine.js";

/** A message that an approved change sends to someone outside: an e-mail, or a call when the person only left a number. */
interface Outgoing extends StoredRecord {
  contact: string;
  subject: string;
  body: string;
  at: string;
  /** The record that the message speaks of, and its version then. The message is out of date once that record changed. */
  about: string;
  aboutVersion: number;
  state: "toSend" | "sent" | "failed" | "toCall" | "called" | "dropped";
}

export interface About {
  collection: string;
  recordID: string;
  version: number;
}

const timeoutMs = 5000;
const collection = "outbox";
const messagesOf = (data: Collections) => rows<Outgoing>(data, collection);

export function isEmail(contact: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);
}

/** How a person will hear of a change, for the note of its card. It never names the contact, since the Assistant reads notes. */
export function howTold(contact: string): string {
  if (contact === "") {
    return "No contact is known: tell the person yourself.";
  }
  if (isEmail(contact)) {
    return "Approving sends them an e-mail.";
  }
  return "They left a phone number: approving adds a call to make, in Requests.";
}

function aboutKey(about: About | undefined): string {
  if (!about) {
    return "";
  }
  return `${about.collection}/${about.recordID}`;
}

export function outgoing(contact: string, subject: string, body: string, about?: About): Write[] {
  if (contact === "") {
    return [];
  }
  let state = "toCall";
  if (isEmail(contact)) {
    state = "toSend";
  }
  return [{ collection, create: { recordID: crypto.randomUUID(), contact, subject, body, at: isoDate(new Date()), about: aboutKey(about), aboutVersion: about?.version ?? 0, state } }];
}

/** Where the message about a record stands, or nothing when there is none. */
export function toldState(data: Collections, collectionName: string, recordID: string): Outgoing["state"] | undefined {
  return messagesOf(data).find((message) => message.about === `${collectionName}/${recordID}`)?.state;
}

function isStillTrue(data: Collections, message: Outgoing): boolean {
  if (message.about === "") {
    return true;
  }
  const cut = message.about.indexOf("/");
  const record = rows(data, message.about.slice(0, cut)).find((entry) => entry.recordID === message.about.slice(cut + 1));
  return record?.version === message.aboutVersion;
}

function change(title: string, from: Outgoing["state"], to: Outgoing["state"], final: boolean): (data: Collections, args: Arguments) => PreparedChange {
  return (data, args): PreparedChange => {
    const message = find<Outgoing>(data, collection, text(args, "messageID"), "This message does not exist.");
    if (message.state !== from) {
      throw new BusinessRefusal("This was already done.");
    }
    if (to === "toSend" && !isStillTrue(data, message)) {
      throw new BusinessRefusal("What this message says changed since. Dismiss it, and write a new one if it is still needed.");
    }
    return {
      title: `${title}: ${message.subject}`,
      about: [{ label: "To", value: message.contact }, { label: "Message", value: message.body }],
      fields: [],
      final,
      reads: [{ collection, recordID: message.recordID }],
      writes: () => [{ collection, recordID: message.recordID, changes: { state: to } }],
      summary: () => `${title}: ${message.subject}`,
    };
  };
}

/** Drops the messages about a record that did not leave yet, because a newer one replaces them. */
export function superseded(data: Collections, collectionName: string, recordID: string): Write[] {
  return messagesOf(data)
    .filter((message) => message.about === `${collectionName}/${recordID}` && ["toSend", "failed", "toCall"].includes(message.state))
    .map((message) => ({ collection, recordID: message.recordID, changes: { state: "dropped" } }));
}

const outcomes: Record<Outgoing["state"], string> = { toSend: "Leaving", sent: "Sent", failed: "The e-mail did not leave", toCall: "Call to make", called: "Told by phone", dropped: "Not sent" };

/** What became of the message about a record, in words for the staff. */
export function toldLine(data: Collections, collectionName: string, recordID: string): string {
  return outcomes[toldState(data, collectionName, recordID) ?? "dropped"];
}

/** The same changes, where dismissing a message also reopens the work it was for. reopen gives what to write, by collection. */
export function outboxChangesReopening(reopen: Record<string, Record<string, Cell>>): Business["changes"] {
  return {
    ...outboxChanges,
    dropMessage: (data, args) => {
      const drop = change("Dismissed", "failed", "dropped", false)(data, args);
      const about = messagesOf(data).find((message) => message.recordID === text(args, "messageID"))?.about ?? "";
      const [collectionName = "", recordID = ""] = [about.slice(0, about.indexOf("/")), about.slice(about.indexOf("/") + 1)];
      const changes = reopen[collectionName];
      return {
        ...drop,
        writes: (values) => {
          const writes = drop.writes(values);
          if (changes) {
            writes.push({ collection: collectionName, recordID, changes });
          }
          return writes;
        },
      };
    },
  };
}

export const outboxChanges: Business["changes"] = {
  markCalled: change("Called", "toCall", "called", true),
  sendAgain: change("Send again", "failed", "toSend", true),
  dropMessage: change("Dismissed", "failed", "dropped", false),
};

/** The calls to make and the e-mails that did not leave, for the staff Assistant: neither the contact nor the text, which can name a buyer. */
export function waitingMessages(data: Collections) {
  return messagesOf(data)
    .filter((message) => message.state === "toCall" || message.state === "failed")
    .map((message) => ({ messageID: message.recordID, subject: message.subject, date: message.at, state: message.state }));
}

/** The calls to make and the e-mails that did not leave. Nothing is shown when there are none. */
export function outboxLanes(data: Collections): BoardView["lanes"] {
  const lane = (label: string, state: Outgoing["state"], actions: { label: string; tool: string }[]) => ({
    label,
    empty: "",
    cards: messagesOf(data)
      .filter((message) => message.state === state)
      .map((message) => ({ recordID: message.recordID, title: message.subject, body: message.body, meta: message.contact, tone: "warning" as const, actions: actions.map((action) => ({ ...action, arguments: { messageID: message.recordID } })) })),
  });
  return [lane("Calls to make", "toCall", [{ label: "Mark as called", tool: "markCalled" }]), lane("E-mails that did not leave", "failed", [{ label: "Send again", tool: "sendAgain" }, { label: "Dismiss", tool: "dropMessage" }])].filter((entry) => entry.cards.length > 0);
}

/** What a person still has to do so that everyone hears: calls to make, e-mails that did not leave and messages kept as drafts. */
export function outboxAttention(data: Collections, drafts: string[], view = "requests"): Attention[] {
  const about = (state: Outgoing["state"]) => messagesOf(data).filter((message) => message.state === state).map((message) => message.subject);
  const counted = (count: number, one: string, many: string) => {
    if (count === 1) {
      return `One ${one}`;
    }
    return `${count} ${many}`;
  };
  const [failed, calls] = [about("failed"), about("toCall")];
  const found: Attention[] = [
    { key: "failed", view, tone: "urgent", title: counted(failed.length, "e-mail did not leave", "e-mails did not leave"), detail: failed.join(" · "), question: "Send the e-mails that did not leave again." },
    { key: "calls", view, tone: "warning", title: counted(calls.length, "call to make", "calls to make"), detail: calls.join(" · "), question: "Which calls do I still have to make?" },
    { key: "drafts", view, tone: "warning", title: counted(drafts.length, "message to send", "messages to send"), detail: `Kept as a draft: ${drafts.join(" · ")}`, question: "Prepare sending the drafts that wait." },
  ];
  return found.filter((_, index) => [failed, calls, drafts][index]?.length);
}

/*
 * Sends what approved changes left in the outbox, one round at a time, to the
 * local mailbox. The activity log gets the real outcome, so nothing says that
 * a message left when it did not.
 */
export function createPostman(engine: Engine, sender: { name: string; address: string }, mailbox: string): (isOurs?: (message: Pick<Outgoing, "about">) => boolean) => Promise<void> {
  const post = async (message: Outgoing): Promise<boolean> => {
    const mail = { From: { Email: sender.address, Name: sender.name }, To: [{ Email: message.contact }], Subject: message.subject, Text: message.body };
    try {
      const answer = await fetch(`${mailbox}/api/v1/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(mail), signal: AbortSignal.timeout(timeoutMs) });
      return answer.ok;
    } catch {
      return false;
    }
  };
  const round = async (isOurs: (message: Pick<Outgoing, "about">) => boolean) => {
    for (const { recordID } of messagesOf(engine.data()).filter((message) => message.state === "toSend" && isOurs(message))) {
      const message = messagesOf(engine.data()).find((entry) => entry.recordID === recordID);
      const left = message && (await post(message));
      engine.merge("Mailbox", (data) => {
        const record = messagesOf(data).find((entry) => entry.recordID === recordID);
        if (!record) {
          return [];
        }
        record.version += 1;
        record.state = "failed";
        if (left) {
          record.state = "sent";
          return [`E-mail sent: ${record.subject}`];
        }
        return [`E-mail did not leave: ${record.subject}`];
      });
    }
  };
  let last: Promise<void> = Promise.resolve();
  return (isOurs = () => true) => {
    const next = () => round(isOurs);
    last = last.then(next, next);
    return last;
  };
}
