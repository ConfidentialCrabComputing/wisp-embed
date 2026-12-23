import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { ConversationPage } from "@usewisp/embed-protocol/conversation";
import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import { maxMessageBytes } from "@usewisp/embed-protocol/turn";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { createAssistantClient, SessionTokenSourceError } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import { InvalidDocument } from "@usewisp/embed-sdk/messageDocuments";
import type { PreparedDocument } from "@usewisp/embed-sdk/messageDocuments";
import { InvalidMessage } from "@usewisp/embed-sdk/messageImages";
import { RequestFailed } from "@usewisp/embed-sdk/transport";
import { classifyTurnOutcome } from "@usewisp/embed-sdk/turnStream";
import type { TurnOutcome } from "@usewisp/embed-sdk/turnStream";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import type { Message, MessageImage } from "@usewisp/embed-react/conversationStore";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useConversationControls } from "@usewisp/embed-react/useConversationControls";
import { useConversationStatus } from "@usewisp/embed-react/useConversationStatus";
import { useDictation } from "@usewisp/embed-react/useDictation";

/*
 * The frontend snippets of the guides in docs/organizations, type-checked
 * with this package.
 */
export const serviceURL = "https://api.embed.usewisp.io";

export async function getSessionToken(): Promise<SessionToken> {
  const response = await fetch("/api/wisp/session-token", { method: "POST", credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`Session Token request failed with HTTP ${response.status}`);
  }
  return sessionTokenSchema.parse(await response.json());
}

export function AssistantPanel(props: { endUserID: string; assistantID: string }) {
  return (
    <ConversationProvider key={props.endUserID} serviceURL={serviceURL} assistantID={props.assistantID} getSessionToken={getSessionToken}>
      <Chat />
    </ConversationProvider>
  );
}

function Chat() {
  const { messages, reply, isReplying, startSession, sendUserMessage, getID } = useConversation();
  const [draft, setDraft] = useState("");

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!getID()) {
      startSession();
    }
    const text = draft;
    setDraft("");
    await sendUserMessage(text);
  };

  return (
    <section>
      {messages.map((message) => (
        <p key={message.key}>{message.text}</p>
      ))}
      {isReplying && <p>{reply}</p>}
      <form onSubmit={send}>
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button type="submit" disabled={isReplying || draft.length === 0}>
          Send
        </button>
      </form>
    </section>
  );
}

export function usePageContext(text: string | undefined): void {
  const { conversationID, sendContextualUpdate } = useConversation();
  useEffect(() => {
    if (!conversationID || !text) {
      return;
    }
    sendContextualUpdate(text).catch((error: unknown) => console.warn("The Contextual Update was not sent", error));
  }, [conversationID, text, sendContextualUpdate]);
}

export function useSendWithImages(): (text: string, images: File[]) => Promise<string | undefined> {
  const { sendUserMessage } = useConversationControls();
  return async (text, images) => {
    try {
      await sendUserMessage(text, { images });
      return undefined;
    } catch (error) {
      if (error instanceof InvalidMessage) {
        return error.reason;
      }
      throw error;
    }
  };
}

export function StoredImage({ image }: { image: MessageImage & { sequence: number } }) {
  const { readImage } = useConversationControls();
  const [url, setURL] = useState<string>();
  useEffect(() => {
    let created: string | undefined;
    let current = true;
    readImage(image.sequence, image.position).then(
      (blob) => {
        if (current) {
          created = URL.createObjectURL(blob);
          setURL(created);
        }
      },
      () => undefined,
    );
    return () => {
      current = false;
      if (created) {
        URL.revokeObjectURL(created);
      }
    };
  }, [readImage, image.sequence, image.position]);
  return <img src={url} alt="Attached image" />;
}

export function History() {
  const { listConversations, startSession, deleteConversation } = useConversationControls();
  const [page, setPage] = useState<ConversationPage>();
  useEffect(() => {
    listConversations().then(setPage, () => undefined);
  }, [listConversations]);
  return (
    <ul>
      {page?.conversations.map((conversation) => (
        <li key={conversation.conversationID}>
          <button type="button" onClick={() => startSession({ conversationID: conversation.conversationID })}>
            {conversation.title ?? "New conversation"}
          </button>
          <button type="button" onClick={() => void deleteConversation(conversation.conversationID)}>
            Delete
          </button>
        </li>
      ))}
    </ul>
  );
}

export function useLatestConversation(): (text: string) => Promise<TurnOutcome> {
  const { resumeLatestConversation, getID, startSession, sendUserMessage } = useConversation();
  useEffect(() => {
    resumeLatestConversation().catch(() => undefined);
  }, [resumeLatestConversation]);
  return async (text) => {
    const outcome = await resumeLatestConversation().catch((error: unknown) => {
      if (error instanceof RequestFailed && error.reason === "aborted") {
        throw error;
      }
      return "failed";
    });
    if (outcome !== "resumed" && !getID()) {
      startSession();
    }
    return sendUserMessage(text);
  };
}

export function useSendKeepingDraft(setDraft: (update: (current: string) => string) => void): (text: string) => Promise<void> {
  const { sendUserMessage } = useConversationControls();
  const putBack = (text: string) => setDraft((current) => current || text);
  return async (text) => {
    setDraft(() => "");
    let outcome: TurnOutcome;
    try {
      outcome = await sendUserMessage(text);
    } catch (error) {
      putBack(text);
      throw error;
    }
    if (outcome.status === "completed") {
      return;
    }
    if (outcome.status === "limit") {
      putBack(text);
      return;
    }
    const { intended, sendAgainHelps } = classifyTurnOutcome(outcome);
    if (!intended && sendAgainHelps) {
      putBack(text);
    }
  };
}

export function MessageRow({ message }: { message: Message }) {
  if (message.role !== "tools") {
    return <p>{message.text}</p>;
  }
  return (
    <div>
      {message.text !== "" && <p>{message.text}</p>}
      <ul>
        {message.calls.map((call) => (
          <li key={call.callID}>
            {call.name}: {call.outcome?.status ?? "running"}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function StatusNotice() {
  const { status, retryAt } = useConversationStatus();
  if (status === "attestation_failed") {
    return <p>The assistant could not verify its server and stopped. Reload the page to try again.</p>;
  }
  if (status === "limit") {
    return <p>You reached the usage limit. Try again after {retryAt}.</p>;
  }
  if (status === "unavailable") {
    return <p>The assistant is unavailable right now. Try again in a moment.</p>;
  }
  return null;
}

export async function askOnce(assistantID: string, question: string, lookUpOrder: (orderID: string, signal: AbortSignal) => Promise<unknown>): Promise<string> {
  const client = createAssistantClient({ serviceURL, assistantID, getSessionToken });
  client.registerTool("lookUpOrder", async (args, { signal }) => lookUpOrder(String(args.orderID), signal));
  try {
    const conversation = client.startConversation();
    const outcome = await conversation.sendMessage(question, {
      onEvent: (event) => {
        if (event.kind === "text.delta") {
          console.log(event.text);
        }
      },
    });
    if (outcome.status !== "completed") {
      throw new Error(`The Turn ended ${outcome.status}`);
    }
    return outcome.text;
  } finally {
    client.close();
  }
}

export function useAttachedDocuments() {
  const { prepareDocument, removeDocument, sendUserMessage } = useConversationControls();
  const [documents, setDocuments] = useState<PreparedDocument[]>([]);
  const attach = async (file: File): Promise<string | undefined> => {
    try {
      const prepared = await prepareDocument(file, file.name);
      setDocuments((current) => [...current, prepared]);
      return undefined;
    } catch (error) {
      if (error instanceof InvalidDocument) {
        return error.reason;
      }
      throw error;
    }
  };
  const remove = async (document: PreparedDocument): Promise<void> => {
    setDocuments((current) => current.filter((item) => item !== document));
    await removeDocument(document);
  };
  const send = async (text: string): Promise<void> => {
    try {
      await sendUserMessage(text, { documents });
    } finally {
      setDocuments((current) => current.filter((item) => !item.sent));
    }
  };
  return { documents, attach, remove, send };
}

export function useSideReading() {
  const { startSideConversation } = useConversationControls();
  return async (file: File): Promise<string> => {
    const side = await startSideConversation();
    try {
      const document = await side.prepareDocument(file, file.name);
      const outcome = await side.sendMessage("List the amounts in this document.", { documents: [document] });
      if (outcome.status !== "completed") {
        throw new Error(`The Turn ended ${outcome.status}`);
      }
      return outcome.text;
    } finally {
      await side.delete().catch(() => undefined);
    }
  };
}

type Auth = { ready: false } | { ready: true; endUserID: string; fetchToken: () => Promise<SessionToken> };

export function SignedInPanel({ auth, assistantID }: { auth: Auth; assistantID: string }) {
  if (!auth.ready) {
    return <p>Loading the assistant…</p>;
  }
  return (
    <ConversationProvider key={auth.endUserID} serviceURL={serviceURL} assistantID={assistantID} getSessionToken={auth.fetchToken}>
      <Chat />
    </ConversationProvider>
  );
}

export function HeaderAssistant(props: { endUserID: string; assistantID: string }) {
  return <AssistantLauncher key={props.endUserID} assistantID={props.assistantID} />;
}

function AssistantLauncher(props: { assistantID: string }) {
  const panelID = useId();
  const [opened, setOpened] = useState(false);
  const [shown, setShown] = useState(false);
  const toggle = () => {
    setOpened(true);
    setShown((current) => !current);
  };
  return (
    <>
      <button type="button" aria-expanded={shown} aria-controls={panelID} onClick={toggle}>
        Ask the assistant
      </button>
      {opened && (
        <div id={panelID} hidden={!shown}>
          <ConversationProvider serviceURL={serviceURL} assistantID={props.assistantID} getSessionToken={getSessionToken}>
            <Chat />
          </ConversationProvider>
        </div>
      )}
    </>
  );
}

export function WalletPanel({ assistantID, wallet }: { assistantID: string; wallet: { chainID: number; address: string } | undefined }) {
  const [lostScope, setLostScope] = useState<string>();
  if (!wallet) {
    return <p>Connect a wallet to see its Conversations.</p>;
  }
  const scope = `eip155:${wallet.chainID}:${wallet.address.toLowerCase()}`;
  return (
    <ConversationProvider serviceURL={serviceURL} assistantID={assistantID} browserKeyScope={scope} onBrowserKeyStorageUnavailable={() => setLostScope(scope)}>
      {lostScope === scope && <p>This browser does not keep your Conversations now. They may not come back after a reload.</p>}
      <Chat />
    </ConversationProvider>
  );
}

export function createPublicClient(assistantID: string, onStorageUnavailable: () => void): AssistantClient {
  return createAssistantClient({ serviceURL, assistantID, onBrowserKeyStorageUnavailable: onStorageUnavailable });
}

export function createBrowserBoundClient(assistantID: string): AssistantClient {
  return createAssistantClient({ serviceURL, assistantID, getSessionToken, browserKey: true });
}

const encoder = new TextEncoder();
const unspacedScripts = ["Hans", "Hant", "Jpan", "Thai", "Laoo", "Khmr", "Mymr", "Tibt"];

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

function localeOf(language: string): string {
  try {
    return Intl.getCanonicalLocales(language.replaceAll("_", "-"))[0] ?? "und";
  } catch {
    return "und";
  }
}

function needsSeparator(typed: string, language: string): boolean {
  if (unspacedScripts.includes(new Intl.Locale(language).maximize().script ?? "")) {
    return false;
  }
  return typed !== "" && !/\s$/.test(typed);
}

function roomFor(typed: string, language: string, limit: number): number {
  let room = limit - byteLength(typed);
  if (needsSeparator(typed, language)) {
    room -= 1;
  }
  return room;
}

function fitSegments(text: string, roomBytes: number, segmenter: Intl.Segmenter): string {
  let fitted = "";
  let used = 0;
  for (const { segment } of segmenter.segment(text)) {
    used += byteLength(segment);
    if (used > roomBytes) {
      break;
    }
    fitted += segment;
  }
  return fitted;
}

function fitText(text: string, roomBytes: number, language: string): string {
  const words = fitSegments(text, roomBytes, new Intl.Segmenter(language, { granularity: "word" }));
  if (words !== "") {
    return words;
  }
  return fitSegments(text, roomBytes, new Intl.Segmenter(language));
}

function appendText(typed: string, spoken: string, language: string): string {
  if (needsSeparator(typed, language)) {
    return `${typed} ${spoken}`;
  }
  return `${typed}${spoken}`;
}

export function DictationComposer(props: { language: string; send: (text: string) => Promise<boolean> }) {
  const dictation = useDictation();
  const { capabilities } = useConversation();
  const [typed, setTyped] = useState("");
  const [reviewed, setReviewed] = useState(true);
  const [sending, setSending] = useState(false);
  const result = dictation.result;
  const applied = useRef(result);
  const [dismissed, setDismissed] = useState(result);
  const active = dictation.status !== "idle";
  const language = localeOf(props.language);
  const limit = capabilities?.maxMessageBytes ?? maxMessageBytes;
  const room = roomFor(typed, language, limit);

  useLayoutEffect(() => {
    if (result === applied.current) {
      return;
    }
    applied.current = result;
    if (result?.kind !== "text") {
      return;
    }
    const spoken = result.text.trimStart();
    if (spoken === "") {
      return;
    }
    const fitted = fitText(spoken, room, language);
    if (fitted !== "") {
      setTyped(appendText(typed, fitted, language));
    }
    if (!result.confirmed || fitted !== spoken) {
      setReviewed(false);
    }
  }, [result, typed, room, language]);

  const toggle = async () => {
    if (dictation.status === "recording") {
      dictation.stop();
      return;
    }
    await dictation.start({ language: props.language, roomBytes: room });
  };

  let shown = typed;
  const partial = dictation.partialText?.trimStart() ?? "";
  if (active && partial !== "") {
    shown = appendText(typed, partial, language);
  }
  let notice = "";
  if (result !== dismissed) {
    if (result?.kind === "refused") {
      notice = `Dictation refused (${result.reason})`;
    }
    if (result?.kind === "text" && result.reason && result.reason !== "captureIncomplete") {
      notice = `Dictation stopped (${result.reason})`;
    }
  }
  let microphone = "Dictate";
  if (dictation.status === "recording") {
    microphone = "Stop";
  }

  const confirm = () => {
    setReviewed(true);
    setDismissed(result);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = typed;
    setDismissed(result);
    setSending(true);
    try {
      const taken = await props.send(text);
      if (taken) {
        setTyped((current) => {
          if (current === text) {
            return "";
          }
          return current;
        });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <textarea
        value={shown}
        readOnly={active}
        onChange={(event) => {
          setTyped(event.target.value);
          setReviewed(true);
          setDismissed(result);
        }}
      />
      {notice !== "" && <p role="alert">{notice}</p>}
      {!reviewed && (
        <p>
          Part of the dictation may be missing. Check the text, then edit it or <button type="button" onClick={confirm}>confirm it</button>.
        </p>
      )}
      {capabilities?.dictation && (
        <button type="button" onClick={toggle} disabled={sending || room <= 0 || dictation.status === "starting" || dictation.status === "transcribing"}>
          {microphone}
        </button>
      )}
      <button type="submit" disabled={active || sending || !reviewed || typed === "" || byteLength(typed) > limit}>
        Send
      </button>
    </form>
  );
}

export function sessionTokenSourceFor(endUserID: string): () => Promise<SessionToken> {
  return async () => {
    const response = await fetch("/api/wisp/session-token", { method: "POST", credentials: "same-origin", headers: { "x-expected-end-user-id": encodeURIComponent(endUserID) } });
    if (response.status === 401) {
      throw new SessionTokenSourceError("signedOut");
    }
    if (response.status === 409) {
      throw new SessionTokenSourceError("endUserChanged");
    }
    if (!response.ok) {
      throw new Error(`Session Token request failed with HTTP ${response.status}`);
    }
    return sessionTokenSchema.parse(await response.json());
  };
}

export function FollowedPanel(props: { endUserID: string; assistantID: string; onSignInChanged: () => void }) {
  const followSignIn = (_message: string, context?: unknown) => {
    if (context instanceof SessionTokenSourceError) {
      props.onSignInChanged();
    }
  };
  return (
    <ConversationProvider endUserKey={props.endUserID} serviceURL={serviceURL} assistantID={props.assistantID} getSessionToken={sessionTokenSourceFor(props.endUserID)} onError={followSignIn}>
      <Chat />
    </ConversationProvider>
  );
}
