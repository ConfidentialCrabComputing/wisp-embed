"use client";

import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { classifyTurnOutcome } from "@usewisp/embed-sdk/turnStream";
import type { TurnOutcome } from "@usewisp/embed-sdk/turnStream";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { getSessionToken, serviceURL, useLatestConversation } from "./guidePanels.js";
import { Transcript } from "./transcriptPanel.js";

interface CommandBarState {
  panelID: string;
  draft: string;
  held: string | undefined;
  shown: boolean;
  setDraft: (text: string) => void;
  ask: () => void;
  toggle: () => void;
  hide: () => void;
  dropHeld: () => void;
  setContainer: (element: HTMLElement | null) => void;
}

const CommandBarContext = createContext<CommandBarState | undefined>(undefined);

function useCommandBar(): CommandBarState {
  const bar = useContext(CommandBarContext);
  if (!bar) {
    throw new Error("Render CommandBar inside CommandBarRoot.");
  }
  return bar;
}

/*
 * Goes in a shared layout that stays mounted across the client-side
 * navigation of its routes, such as app/layout.tsx of the Next.js app
 * router. It mounts the provider on the first question or the first open,
 * then keeps it mounted. The header's CommandBar can mount again on each
 * page: the provider, its open Conversation and a reply that streams stay
 * here. A new endUserID or assistantID unmounts the provider and starts the
 * bar closed and empty again. Render one CommandBar per root at a time: the
 * panel is the one of the CommandBar mounted last.
 */
export function CommandBarRoot(props: { endUserID: string; assistantID: string; children: ReactNode }) {
  const panelID = useId();
  const [owner, setOwner] = useState({ endUserID: props.endUserID, assistantID: props.assistantID });
  const [opened, setOpened] = useState(false);
  const [shown, setShown] = useState(false);
  const [draft, setDraft] = useState("");
  const [held, setHeld] = useState<string>();
  const [container, setContainer] = useState<HTMLElement | null>(null);
  if (owner.endUserID !== props.endUserID || owner.assistantID !== props.assistantID) {
    setOwner({ endUserID: props.endUserID, assistantID: props.assistantID });
    setOpened(false);
    setShown(false);
    setDraft("");
    setHeld(undefined);
  }
  const ask = () => {
    const text = draft.trim();
    if (text === "" || held !== undefined) {
      return;
    }
    setHeld(text);
    setDraft("");
    setOpened(true);
    setShown(true);
  };
  const toggle = () => {
    setOpened(true);
    setShown((current) => !current);
  };
  const putBack = (text: string) => {
    setDraft((current) => [text, held, current].filter((part) => part !== undefined && part !== "").join(" "));
    setHeld(undefined);
  };
  const bar: CommandBarState = { panelID, draft, held, shown, setDraft, ask, toggle, hide: () => setShown(false), dropHeld: () => setHeld(undefined), setContainer };
  return (
    <CommandBarContext.Provider value={bar}>
      {props.children}
      {opened && (
        <ConversationProvider serviceURL={serviceURL} assistantID={props.assistantID} getSessionToken={getSessionToken}>
          <CommandBarConversation container={container} held={held} onTaken={() => setHeld(undefined)} putBack={putBack} />
        </ConversationProvider>
      )}
    </CommandBarContext.Provider>
  );
}

export function CommandBar() {
  const bar = useCommandBar();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    bar.ask();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      bar.hide();
    }
  };
  return (
    <div className="commandBar" onKeyDown={escape}>
      <form onSubmit={submit}>
        <input aria-label="Ask the assistant" placeholder="Ask about your account" value={bar.draft} onChange={(event) => bar.setDraft(event.target.value)} />
        <button type="submit" disabled={bar.draft.trim() === "" || bar.held !== undefined}>
          Ask
        </button>
        <button type="button" aria-expanded={bar.shown} aria-controls={bar.panelID} onClick={bar.toggle}>
          Conversation
        </button>
      </form>
      {bar.held !== undefined && (
        <p role="status">
          Sends when the answer ends: {bar.held}{" "}
          <button type="button" onClick={bar.dropHeld}>
            Do not send
          </button>
        </p>
      )}
      <div ref={bar.setContainer} id={bar.panelID} hidden={!bar.shown} />
    </div>
  );
}

function worthSendingAgain(outcome: TurnOutcome): boolean {
  if (outcome.status === "completed") {
    return false;
  }
  if (outcome.status === "limit") {
    return true;
  }
  const { intended, sendAgainHelps } = classifyTurnOutcome(outcome);
  return !intended && sendAgainHelps;
}

/*
 * Sends the held question once no reply runs and no send of this bar is on
 * its way, so a question typed during a reply waits for its end and never
 * cancels its Client Tool round. A send waits for the latest Conversation to
 * be reopened, and for a reply found running in it to end. A send that is
 * worth sending again goes back to the draft, before a held question and a
 * newer draft, and nothing goes until the End User asks again. The sending
 * ref keeps one send at a time across renders and the double effects of
 * StrictMode; the latest ref gives a settled send the root's current held
 * question. The transcript renders here, inside the provider, and shows in
 * the panel of the header mounted now.
 */
function CommandBarConversation(props: { container: HTMLElement | null; held: string | undefined; onTaken: () => void; putBack: (text: string) => void }) {
  const { isReplying } = useConversation();
  const send = useLatestConversation();
  const sending = useRef(false);
  const mounted = useRef(false);
  const latest = useRef(props);
  const [, setSettled] = useState(0);

  useEffect(() => {
    latest.current = props;
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const text = props.held;
    if (text === undefined || sending.current || isReplying) {
      return;
    }
    sending.current = true;
    props.onTaken();
    const putBack = () => {
      if (mounted.current) {
        latest.current.putBack(text);
      }
    };
    send(text)
      .then((outcome) => {
        if (worthSendingAgain(outcome)) {
          putBack();
        }
      }, putBack)
      .finally(() => {
        sending.current = false;
        setSettled((count) => count + 1);
      });
  });

  if (!props.container) {
    return null;
  }
  return createPortal(<Transcript />, props.container);
}
