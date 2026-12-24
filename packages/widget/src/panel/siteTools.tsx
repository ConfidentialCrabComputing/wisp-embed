import { useEffect, useRef, useState } from "react";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { ToolDeclined } from "@usewisp/embed-sdk/toolRound";
import type { Message } from "@usewisp/embed-react/conversationStore";
import type { LoaderMessage, ToolCardContent, ToolEdits } from "../shared/messages.js";
import type { ContactMemory } from "./contactMemory.js";
import type { HostBridge } from "./hostBridge.js";
import { callOf, readReceipts, receiptOf, writeReceipts } from "./receipts.js";
import type { ToolView, ToolViewButton } from "../shared/toolView.js";
import { readViews, writeViews } from "./views.js";
import type { KeptView } from "./views.js";

export interface PendingCard {
  requestID: number;
  card: ToolCardContent;
  sending: boolean;
  contact: ContactMemory;
  confirm: (contact: string, edits: ToolEdits) => void;
  decline: () => void;
}

interface Sent {
  callID: string;
  card: ToolCardContent;
  contact: string;
  edits: ToolEdits;
}

type Answer = Extract<LoaderMessage, { kind: "toolCard" | "toolResult" }>;

/*
 * Runs one call of a site tool: asks the page, shows its card when it sends
 * one, and gives the answer to the model. Confirming lets the page act;
 * declining, stopping or running out of time does not. Once the page did it,
 * a receipt takes the place of the card.
 */
export function useSiteTools(bridge: HostBridge, contact: ContactMemory, shown: { conversationID?: string; messages: readonly Message[] }) {
  const [names, setNames] = useState<string[]>([]);
  const [pending, setPending] = useState<PendingCard[]>([]);
  const answers = useRef(new Map<number, (answer: Answer) => void>());
  const requests = useRef(0);
  const [receipts, setReceipts] = useState(readReceipts);
  const [views, setViews] = useState(readViews);
  const [pressing, setPressing] = useState<ToolViewButton>();
  const taken = useRef(new Set(receipts.map((receipt) => receipt.callID)));
  const conversation = useRef(shown);
  conversation.current = shown;
  const keep = ({ callID, card, ...sent }: Sent, conversationID: string) => {
    if (sent.contact !== "") {
      contact.write(sent.contact);
    }
    setReceipts((kept) => writeReceipts([...kept, receiptOf(card, sent, { conversationID, callID })]));
  };
  useEffect(
    () =>
      bridge.subscribe((message) => {
        if (message.kind === "tools") {
          setNames(message.names);
        }
        if (message.kind === "toolCard" || message.kind === "toolResult") {
          answers.current.get(message.requestID)?.(message);
        }
      }),
    [bridge],
  );
  const place = (view: ToolView, name: string, args: Record<string, unknown>, sent: Sent | undefined, conversationID: string) => {
    const callID = sent?.callID ?? callOf(conversation.current.messages, name, args, taken.current) ?? crypto.randomUUID();
    taken.current.add(callID);
    setViews((kept) => writeViews([...kept, { conversationID, callID, view }]));
  };
  const call = (name: string, args: Record<string, unknown>, signal: AbortSignal, onView = (view: ToolView, sent: Sent | undefined, conversationID: string) => place(view, name, args, sent, conversationID)) =>
    new Promise<unknown>((resolve, reject) => {
      requests.current += 1;
      const requestID = requests.current;
      const { conversationID = "" } = conversation.current;
      let sent: Sent | undefined;
      const drop = () => setPending((cards) => cards.filter((card) => card.requestID !== requestID));
      const end = (settle: () => void) => {
        answers.current.delete(requestID);
        signal.removeEventListener("abort", stopped);
        drop();
        settle();
      };
      const stopped = () => {
        bridge.send({ kind: "toolStop", requestID });
        end(() => reject(new Error("Stopped before an answer.")));
      };
      signal.addEventListener("abort", stopped, { once: true });
      answers.current.set(requestID, (answer) => {
        if (answer.kind === "toolResult") {
          end(() => {
            if (answer.ok) {
              if (sent) {
                keep(sent, conversationID);
              }
              if (answer.view) {
                onView(answer.view, sent, conversationID);
              }
              resolve(JSON.parse(answer.text));
              return;
            }
            reject(new Error(answer.text));
          });
          return;
        }
        const callID = callOf(conversation.current.messages, name, args, taken.current) ?? crypto.randomUUID();
        taken.current.add(callID);
        const card: PendingCard = {
          requestID,
          card: answer.card,
          sending: false,
          contact,
          confirm: (written, edits) => {
            sent = { callID, card: answer.card, contact: written, edits };
            setPending((cards) =>
              cards.map((shown) => {
                if (shown.requestID === requestID) {
                  return { ...shown, sending: true };
                }
                return shown;
              }),
            );
            bridge.send({ kind: "toolConfirm", requestID, contact: written, edits });
          },
          decline: () => {
            bridge.send({ kind: "toolStop", requestID });
            end(() => reject(new ToolDeclined()));
          },
        };
        setPending((cards) => [...cards, card]);
      });
      bridge.send({ kind: "tool", requestID, name, text: JSON.stringify(args) });
    });
  /*
   * Runs the tool of a button that the End User pressed, without the model.
   * What comes of it takes the place of the view, or stands below it when the
   * button was on one of its items. Gives the result, for the model to know.
   */
  const press = async (kept: KeptView, button: ToolViewButton, onItem: boolean): Promise<unknown> => {
    setPressing(button);
    const change = (next: Partial<KeptView>) => setViews((all) => writeViews(all.map((entry) => ({ ...entry, ...(entry.callID === kept.callID && next) }))));
    const show = (view: ToolView) => {
      if (onItem) {
        change({ after: view });
        return;
      }
      if (kept.after?.buttons.includes(button)) {
        change({ after: view });
        return;
      }
      change({ view });
    };
    try {
      return await call(button.tool ?? "", button.args ?? {}, new AbortController().signal, show);
    } catch (error) {
      show({ title: (error as Error).message, items: [], buttons: [] });
      throw error;
    } finally {
      setPressing(undefined);
    }
  };
  const forget = (conversationID: string) => {
    setReceipts((kept) => writeReceipts(kept.filter((receipt) => receipt.conversationID !== conversationID)));
    setViews((kept) => writeViews(kept.filter((view) => view.conversationID !== conversationID)));
  };
  return { names, pending, receipts, views, pressing, press, forget, call };
}

export function SiteToolHandler({ name, call }: { name: string; call: ReturnType<typeof useSiteTools>["call"] }) {
  useConversationClientTool(name, (args, { signal }) => call(name, args, signal));
  return null;
}
