import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { ToolDeclined } from "@usewisp/embed-sdk/toolRound";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { useDictation } from "@usewisp/embed-react/useDictation";

const serviceURL = "https://api.embed.usewisp.io";

export interface TaskDraft {
  projectID: string;
  title: string;
}

export interface PanelProps {
  endUserID: string;
  assistantID: string;
  confirmTask: (draft: TaskDraft, signal: AbortSignal) => Promise<boolean>;
  createTask: (draft: TaskDraft, signal: AbortSignal) => Promise<{ taskID: string }>;
}

async function getSessionToken(): Promise<SessionToken> {
  const response = await fetch("/api/wisp/session-token", { method: "POST", credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`Session Token request failed with HTTP ${response.status}`);
  }
  return sessionTokenSchema.parse(await response.json());
}

function waitingUntil(retryAt: string | undefined): boolean {
  return retryAt !== undefined && Date.parse(retryAt) > Date.now();
}

function taskDraftOf(args: Record<string, unknown>): TaskDraft {
  return { projectID: String(args.projectID), title: String(args.title) };
}

export function HelpPanel(props: PanelProps) {
  return (
    <ConversationProvider endUserKey={props.endUserID} serviceURL={serviceURL} assistantID={props.assistantID} getSessionToken={getSessionToken}>
      <Chat confirmTask={props.confirmTask} createTask={props.createTask} />
    </ConversationProvider>
  );
}

function Chat(props: Pick<PanelProps, "confirmTask" | "createTask">) {
  const { status, retryAt, messages, reply, isReplying, startSession, sendUserMessage, getID } = useConversation();
  const dictation = useDictation();
  const [draft, setDraft] = useState("");

  useConversationClientTool("createTask", async (args, { signal }) => {
    const task = taskDraftOf(args);
    const accepted = await props.confirmTask(task, signal);
    signal.throwIfAborted();
    if (!accepted) {
      throw new ToolDeclined();
    }
    return props.createTask(task, signal);
  });

  const [, setClock] = useState(0);
  useEffect(() => {
    const delayMs = Date.parse(retryAt ?? "") - Date.now();
    if (!(delayMs > 0)) {
      return;
    }
    const timer = setTimeout(() => setClock(Date.now()), delayMs);
    return () => clearTimeout(timer);
  }, [retryAt]);

  useEffect(() => {
    if (dictation.text) {
      setDraft(dictation.text);
    }
  }, [dictation.text]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!getID()) {
      startSession();
    }
    const text = draft;
    setDraft("");
    await sendUserMessage(text);
  };

  const dictate = async () => {
    if (dictation.status === "recording") {
      dictation.stop();
      return;
    }
    await dictation.start();
  };

  if (status === "attestation_failed") {
    return <p>The assistant could not verify its server and stopped. Reload the page to try again.</p>;
  }
  return (
    <section>
      {messages.map((message) => (
        <p key={message.key}>{message.text}</p>
      ))}
      {isReplying && <p>{reply}</p>}
      <form onSubmit={send}>
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="button" onClick={dictate}>
          Dictate
        </button>
        <button type="submit" disabled={isReplying || draft.length === 0 || waitingUntil(retryAt)}>
          Send
        </button>
      </form>
    </section>
  );
}
