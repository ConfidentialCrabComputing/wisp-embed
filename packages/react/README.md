# Wisp Embed React

React bindings for the framework-free SDK (`@usewisp/embed-sdk`): a provider and hooks, no UI components. Names and shapes follow `@elevenlabs/react@1.23.1` wherever the concept matches, so one interface can sit in front of either provider. Peer dependency: React `^18.3.0 || ^19.0.0` (tested on 18.3 and 19).

For Organizations: [guide for AI coding agents](../../docs/organizations/agent-guide.md), [quick start](../../docs/organizations/quick-start.md), [integration requirements](../../docs/organizations/integration-requirements.md) and [the guarantee](../../docs/organizations/guarantee.md).

```tsx
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { useDictation } from "@usewisp/embed-react/useDictation";

<ConversationProvider key={endUserID} serviceURL={serviceURL} assistantID={assistantID} getSessionToken={mintFromYourBackend} onMessage={log} onStatusChange={track} onError={report}>
  <Chat />
</ConversationProvider>;

function Chat() {
  const { status, messages, reply, isReplying, startSession, sendUserMessage } = useConversation();
  useConversationClientTool("createPaymentLink", async ({ amount }, { signal }) => createLink(amount, signal));
  const { status: dictating, text, start, stop } = useDictation();
  // startSession() once, then sendUserMessage(text, { images }) per message
}
```

## Provider

`ConversationProvider({serviceURL, assistantID, endUserKey?, getSessionToken?, browserKey?, browserKeyScope?, browserKeyStore?, onBrowserKeyStorageUnavailable?, fetch?, verification?, onMessage?, onStatusChange?, onError?, children})`

- One client per provider, created by an effect and closed by its cleanup. Under StrictMode, setup–cleanup–setup leaves one live client with every Client Tool, subscription and the open Conversation attached again. A change of `fetch` or `verification`, and with `getSessionToken` and without `browserKey` of `serviceURL` or `assistantID`, replaces the client and keeps the open Conversation; callbacks and `getSessionToken` are read through refs and never replace it. Give `fetch` a stable identity (a module-level function or `useCallback`): an inline arrow is a new `fetch` on every render, so it replaces the client and cuts off a streaming Turn and dictation.
- **Give the provider the signed-in End User** (`endUserKey={endUserID}`, or `key={endUserID}`): another value mounts the provider again, because a client belongs to one End User's Session Tokens, and its Conversations, tools and status must not carry over. When `getSessionToken` throws a `SessionTokenSourceError` (`signedOut` or `endUserChanged`, from `@usewisp/embed-sdk/client`), also during a renewal without a request, the provider ends the open Conversation as `endSession()` does, empties the view, cancels a dictation under way, ends a send that waits for the token as `aborted`, calls `onError(kind, error)` once per error thrown, and shows the `error` status with the kind as `message`, even over `limit` or `unavailable`, until `getSessionToken` returns a token again or a later operation succeeds or fails with another code.
- **Without a backend**, for an Assistant in `noBackend` mode, leave out `getSessionToken`: the client uses the page's Browser Key, as the SDK's `createAssistantClient` does. A provider without `getSessionToken` is in this mode even for one render, so render none until the token source of a backend is ready. `browserKeyScope`, `browserKeyStore` and `onBrowserKeyStorageUnavailable` are the SDK options of the same names (see the SDK README); the callback is read through a ref and runs once per client, so again after a change that replaces the client. Without `getSessionToken`, give `browserKeyStore` a stable identity, as for `fetch`: another store is another End User, so an inline `createMemoryKeyStore()` mounts the children again on every render. No store is the page's `defaultKeyStore()`, and beside `getSessionToken` the store is unused and changes nothing. The client refuses `browserKeyScope` with `getSessionToken` and without `browserKey`, and an empty or ill-formed scope, by throwing from the provider's effect, which an error boundary catches: render no provider rather than `browserKeyScope={address ?? ""}`. A dapp gives each wallet its own history with `browserKeyScope={address}`, the same value for the same wallet each time, such as the lowercase address (the provider compares it as it is), with the chain in it (`eip155:1:0xabc…`) when one address must not share a history across chains. When the wallet disconnects, render no provider: without a scope the provider uses the default key, a history of its own that belongs to no wallet. Without `getSessionToken`, a new `browserKeyScope`, `browserKeyStore`, `serviceURL` origin or `assistantID` (compared in lowercase), which each select another Browser Key, or adding or removing `getSessionToken`, is another End User: the provider mounts its children again with a new client, so the first view of the next End User is already empty, and the previous client's Turn, document upload, dictation, Client Tool results and storage report end with it and never reach the new view. The scope is local and is not authentication: anyone with the same browser profile can select any wallet's scope and read its history, and the provider asks for no wallet signature.
- **With a backend and a Browser Key**, for an Assistant in `browserKey` mode, give `getSessionToken` and `browserKey`: the client proves the page's Browser Key beside the backend's token, as the SDK's `browserKey: true` does, and `browserKeyScope`, `browserKeyStore` and `onBrowserKeyStorageUnavailable` select and keep that key as without a backend. Adding or removing `browserKey`, and with it a new `browserKeyScope`, `browserKeyStore`, `serviceURL` origin or `assistantID`, which each select another Browser Key, is another End User: the provider mounts its children again with a new client, and the open Conversation does not carry over.
- `verification="off"` skips the service's attestation and is accepted only when the page (or, outside a browser, the service URL) is on `localhost`, `127.0.0.1` or `[::1]`: for local development and tests only, never in production.

| Callback | Wisp Embed | ElevenLabs |
|---|---|---|
| `onMessage` | `{message, role: "user" \| "agent", turnID?}`, once per message the End User sends and per completed answer | `MessagePayload {message, role: "user" \| "agent", source: "user" \| "ai", event_id, response_id?, attachments?}`, per transcribed or spoken message |
| `onStatusChange` | `{status}` with the statuses below, when the status changes | `{status}`: `disconnected`, `connecting`, `connected`, `disconnecting` |
| `onError` | `(message, context?)`: the failure code (`conversationNotFound`, `limit`, `busy`, …) and the outcome or error | `(message, context?)` |

## One interface in front of both providers

```tsx
interface AssistantPanel {
  status: string;
  start: () => void;
  send: (text: string) => void;
  end: () => void;
}

function useWispPanel(): AssistantPanel {
  const { status, startSession, sendUserMessage, endSession } = useConversation();
  return { status, start: () => void startSession(), send: (text) => void sendUserMessage(text), end: endSession };
}

function useElevenLabsPanel(agentId: string): AssistantPanel {
  const { status, startSession, sendUserMessage, endSession } = useElevenLabsConversation();
  return { status, start: () => startSession({ agentId }), send: sendUserMessage, end: endSession };
}
```

`useElevenLabsConversation` is `useConversation` from `@elevenlabs/react`, under its own `ConversationProvider`. The panel renders the same whichever hook feeds it; Wisp-only state (`messages`, `reply`, `retryAt`, Client Tool cards) is read from `useConversation()` where the panel wants it.

## Hooks

| Wisp Embed | Returns | ElevenLabs counterpart |
|---|---|---|
| `useConversation()` | `status`, `message`, `retryAt`, `limitScope`, `messages`, `reply`, `isReplying`, `isInitializing`, `capabilities`, `conversationID`, `startSession({conversationID?, cancelRunning?}) → string`, `resumeLatestConversation() → Promise<"resumed" \| "empty">`, `endSession({cancelRunning?})`, `stop() → Promise<StopResult>`, `sendUserMessage(text, {images?, documents?}) → Promise<TurnOutcome>`, `trySendUserMessage(text, {images?, documents?}) → Promise<TurnOutcome \| {status: "busy"}>`, `prepareDocument(file, name) → Promise<PreparedDocument>`, `removeDocument(document) → Promise<void>`, `sendContextualUpdate(text) → Promise<void>`, `listConversations({cursor?})`, `deleteConversation(id)`, `readImage(sequence, position) → Promise<Blob>`, `getID() → string`, `startSideConversation({contextualUpdates?}) → Promise<Conversation>` | `useConversation()`: `status`, `message`, `startSession(options) → void`, `endSession`, `sendUserMessage(text) → void`, `sendContextualUpdate(text) → void`, `getId`, plus audio state and controls |
| `useConversationStatus()` | `{status, message?, retryAt?, limitScope?}`, re-rendering only when it changes | `useConversationStatus()`: `{status, message?}` |
| `useConversationControls()` | the stable actions of `useConversation()` | `useConversationControls()` |
| `useConversationClientTool(name, handler)` | — ; `handler(args, {signal})` returns the result or throws (`ToolDeclined` to decline) | `useConversationClientTool(name, handler)`; `handler(params)` returns `string \| number \| void` |
| `useDictation()` | `status` (`idle`, `starting`, `recording`, `transcribing`), `inputLevel`, `text`, `partialText`, `capturing`, `confirmed`, `result`, `start({language, roomBytes}?) → Promise<DictationResult \| undefined>`, `stop()`, `cancel()`, `getInputVolume()` | `useScribe()`: `status`, `partialTranscript`, `committedTranscripts`, `connect`, `disconnect`, `commit`, … |

- **Status:** `disconnected` (no session), `connecting` (a reopened Conversation reading its history), `connected`, `error` (the last operation's own failure, such as `conversationNotFound`), `limit` (with `limitScope`, the scope of the refusal) and `unavailable` with `retryAt` when known, and `attestation_failed`, final for the client instance. A later success clears `error`, `unavailable` and, once a Turn runs again, `limit`. Only a new client clears `attestation_failed`: a remount, or a change of `serviceURL`, `assistantID`, `fetch` or `verification`, which replaces the client.
- **Messages** (`conversationStore.ts`): every message has `source: "history" | "currentClient"`, which does not change: `"currentClient"` for a message sent from this provider and the rounds and answer of its Turns, kept when the stored history replaces them through the message ids its Turns go out under, and `"history"` for every other message (a reopened Conversation, a Turn followed after a reload, the closure of a round left without results). `{key, role: "user", text, images, documents, messageID?, turnID?, createdAt?}`, `documents` being the description of each attached document (`{documentID, name, mediaType, byteLength, pageCount?, characters, readable}`), from the prepared documents while the message is sent and from the history once it is stored, `{key, role: "assistant", text, failure?, failureDetail?}` (a failed Turn keeps the text streamed before it, with `failure` set to its reason and, for `modelFailed`, `failureDetail` set to the detail the service gave), and `{key, role: "tools", text, calls: [{callID, name, arguments, problem?, outcome?}], outstanding}` for a round of Client Tool calls with the text that came with them and each call's full `ToolOutcome`. Keys are stable: a sent message keeps its key through the message ids its Turns go out under, its answer is keyed by that message (so a recovered answer keeps its key), and rounds are keyed by their Turn. Results are paired with the round they answer, which is stored by the Turn before them. An unchanged message keeps its object on every update, a history read included, and `messages` stays the same array when no message changed; a message whose fields changed is a new object.
- **Failure sentences** (`failureSentences.ts`): `failureSentence(code, overrides?)` gives a short English sentence for a Turn's failure reason or a refusal code (`failure` of an answer, `message` of the `error` status), with `overrides` winning and `fallbackFailureSentence` for an unknown code; `defaultFailureSentences` holds the defaults.
- **Sessions:** `startSession()` returns a new id from `crypto.randomUUID()` and makes no request; the first Turn creates the Conversation. `startSession({conversationID})` reads that Conversation's history (closing a round left outstanding as `interrupted`, without running its handler); sends wait for it. Starting another session or `endSession()` ends the current one: its late reads and events change nothing. Deleting the active Conversation ends it locally.
- **Side Conversations:** `startSideConversation()` waits for the provider's client and starts an SDK `Conversation` on it, with no second handshake. The open Conversation, `messages`, `reply`, `onMessage` and `onError` ignore it; `status` follows the shared client, so a side Turn's limit or unavailability shows there. It runs the provider's Client Tools, and stops with the client the provider replaces. `side.delete()` deletes it without an `error` status or `onError`, and resolves when nothing stored it.
- **Replies:** `reply` is the newest send's streamed text; `isReplying` stays true until the newest send's chain ends, an earlier send never clears it. After every send chain, including one recovered after a lost stream, the messages are replaced by the stored history.
- **Stop:** `stop()` calls `Conversation.stop()` of `@usewisp/embed-sdk` on the current session, or answers `"idle"` without one. A cancelled answer keeps its partial text with `failure: "cancelled"`; it sets no error status. `startSession({cancelRunning: true})` and `endSession({cancelRunning: true})` stop the reply of the session they leave, when it replies or still loads a reopened Conversation; an idle session is left without a request, so a Turn another page runs keeps running. The session they leave stays open until that Stop ends, so a Client Tool round closes as cancelled, and the next session waits for it before its first send or the first read of a reopened Conversation, so neither meets `concurrentTurns`. A reply followed in a reopened Conversation is stopped too, by the message ID the session follows, so a newer Turn that another page started keeps running.
- **Client Tools:** one handler per name across mounted components (a second mount of the same name throws in every build); the handler of the latest render runs; unmounting stops serving the name. Handlers get an `AbortSignal` aborted by a timeout or a newer message.
- **Dictation:** record-then-transcribe through the service by default; `start({language, roomBytes})` asks for a realtime dictation, whose `partialText` follows the End User's speech, as `client.dictation.start` does in `@usewisp/embed-sdk`. `capturing` is true while the microphone records; `confirmed` is false for a realtime text cut at the room or kept after a failure. The page keeps its input read-only while `status` is not `idle` and Send off while `confirmed` is false, until the End User edits or confirms the text. `text` is cleared by a new `start()`; a recording is cancelled when the component that started it unmounts, never by another one. With dictation off, `start()` resolves `{kind: "refused", reason: "dictationOff"}` without opening the microphone.

## Differences from `@elevenlabs/react`

- **Turn-based, not a voice session:** `startSession` opens no socket; nothing runs between messages. There is no `mode`, `isSpeaking`, `isListening`, mute, volume, device, feedback, MCP, multimodal upload or user-activity API (`useConversationInput`, `useConversationMode`, `useConversationFeedback` and the audio controls are omitted).
- **Statuses:** ElevenLabs' four plus `limit`, `unavailable` and `attestation_failed`, with `retryAt`.
- **History and message state:** stored Conversations can be listed, reopened and deleted; `messages`, `reply` and `isReplying` are kept for you instead of left to `onMessage`.
- **Return values:** `startSession` returns the Conversation id; `sendUserMessage` resolves with the Turn's outcome (`completed`, `failed` with a reason, any detail and any partial text, or `limit`).
- **Images:** `sendUserMessage(text, {images: Blob[]})` and `readImage`, instead of `sendMultimodalMessage`/`uploadFile`.
- **Documents:** `prepareDocument(file, name)` uploads a document before its message and resolves with a `PreparedDocument` (`@usewisp/embed-sdk/messageDocuments`); `removeDocument(document)` deletes it; `sendUserMessage(text, {documents})` sends the prepared ones. The package keeps no list of prepared documents and ships no attach control: the page keeps the handles it got. Both calls need a session. `prepareDocument` uploads to the open Conversation and `removeDocument` deletes in the Conversation the document was uploaded to. A failure sets the `error` status and calls `onError` like any operation, except an `InvalidDocument` and a removal answered 404 `documentNotFound`, which counts as done. The SDK's checks, its `InvalidDocument` reasons and its upload again after `documentNotFound` apply as described in `packages/sdk/README.md`.
- **Client Tool results and abort signals:** handlers receive `{signal}` and may return any JSON value; each call ends `ok`, `error`, `declined`, `cancelled`, `timed_out` or `interrupted`, shown on its card.
- **Turns from another tab:** a tab watching another tab's Turn shows that Turn's Client Tool round as pending, and closes it as `interrupted` only on its own next send or when the Conversation is reopened, never while watching.
- **Dictation:** `useDictation` records a whole clip and returns its text, or, with a measured language and realtime on, streams `partialText` from one dictation (`useScribe` streams partial and committed transcripts over a socket). A spent daily allowance of dictation seconds leaves the Conversation status as it is: a refused clip or start has `result` `{kind: "refused", reason: "dictationBudgetExhausted", retryAt?}`, and a realtime dictation the allowance ended has `result` `{kind: "text", text, confirmed: false, retryAt}` without `reason`, its `text` possibly empty.
- **Hooks:** the provider, `useConversation`, `useConversationStatus`, `useConversationControls`, `useConversationClientTool` and `useDictation`; no `useRawConversation`.
- **Names:** `getID()` where ElevenLabs has `getId()`.
