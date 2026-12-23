---
description: "Render every role and field of the messages, the streamed reply, failed answers and the status, with default sentences for the failure codes."
sidebar_label: "Render the transcript"
---

# Render the transcript

`useConversation()` gives the Conversation ready to render: `messages`, the streaming `reply`, and the status. This page walks every role and field, and builds one complete transcript. The package ships no interface: change the markup and the words as you like.

The example imports these names:

```tsx
import { memo } from "react";
import type { ConversationStatus } from "@usewisp/embed-react/conversationStatus";
import type { Message, ToolCard } from "@usewisp/embed-react/conversationStore";
import { failureSentence } from "@usewisp/embed-react/failureSentences";
import { useConversation } from "@usewisp/embed-react/useConversation";
```

## The transcript

Render the messages in order, keyed by `key`, then the reply while it streams, then a notice for the status:

```tsx
export function Transcript() {
  const { messages, reply, isReplying, status, message, retryAt } = useConversation();
  return (
    <section aria-label="Conversation">
      <ol>
        {messages.map((item) => (
          <TranscriptMessage key={item.key} message={item} />
        ))}
        {isReplying && reply !== "" && <li className="assistant">{reply}</li>}
      </ol>
      <TranscriptNotice status={status} code={message} retryAt={retryAt} isReplying={isReplying} last={messages.at(-1)} />
    </section>
  );
}
```

While an answer streams, `reply` holds its text and `isReplying` is `true`. When it ends, the answer is in `messages` and `reply` is empty. Replies are Markdown: render them as plain text, as here, or follow [Render replies safely](react.md#render-replies-safely).

## Fields of every message

| Field | What it is |
|---|---|
| `key` | Stable for the life of the message, also when the stored history replaces it. Use it as the React key |
| `role` | `"user"`, `"tools"` or `"assistant"`: see below |
| `source` | `"currentClient"` or `"history"`: see [Messages](react.md#messages) |
| `turnID` | The Turn of the message, once the Turn started |
| `messageID` | The ID of the End User's message that the Turn answers: a message of the End User, its rounds and its answer have the same one. It is set once the stored history holds the message. A message stored by an older release has none. Use `key`, not `messageID`, to tell messages apart |
| `createdAt` | When the service stored the message, as an ISO 8601 time. It is set once the stored history holds the message |

## One message

```tsx
export const TranscriptMessage = memo(function TranscriptMessage({ message }: { message: Message }) {
  if (message.role === "user") {
    return (
      <li className="endUser">
        <p>{message.text}</p>
        {message.documents.map((document) => (
          <p key={document.documentID}>Attached: {document.name}</p>
        ))}
        {message.images.length > 0 && <p>Images: {message.images.length}</p>}
      </li>
    );
  }
  if (message.role === "tools") {
    return (
      <li className="tools">
        {message.text !== "" && <p>{message.text}</p>}
        <ul>
          {message.calls.map((call) => (
            <li key={call.callID}>
              {call.name}: {callState(call, message.outstanding)}
            </li>
          ))}
        </ul>
      </li>
    );
  }
  return (
    <li className="assistant">
      {message.text !== "" && <p>{message.text}</p>}
      {message.failure !== undefined && (
        <p className="failure" role={announced(message)}>
          {failureSentence(message.failure)}
        </p>
      )}
    </li>
  );
});
```

### A message of the End User

`role: "user"` has `text`, `images` and `documents`.

- Each image has `mediaType`, `byteLength`, `position` and, once the stored history holds the message, `sequence`. To show a stored image, read it with `readImage(sequence, position)`: see [Show stored images](images.md#show-stored-images). An image of a message that only this page holds yet has no `sequence`.
- Each document is its description: `documentID`, `name`, `mediaType`, `byteLength`, `pageCount?`, `characters` and `readable`. See [Documents](documents.md).

### A round of Client Tool calls

`role: "tools"` has `text`, `calls` and `outstanding`.

- `text` is what the model wrote before it asked for the calls, such as "Let me look up your order." Show it above the calls: a transcript that shows only the call labels loses it.
- Each call has `callID`, `name`, `arguments`, and `problem` when the service did not let it run, such as `invalidArguments`.
- `outcome` is set once the call ended. Its `status` is `ok` with `result`, or `error`, `declined`, `cancelled`, `timed_out` or `interrupted` with `message`. A result cut to its bound also has `note`. See [Client Tools](client-tools.md).
- `outstanding` is `true` while the round waits for its results.

```tsx
export function callState(call: ToolCard, outstanding: boolean): string {
  if (call.problem !== undefined) {
    return "not run";
  }
  if (call.outcome !== undefined) {
    return call.outcome.status;
  }
  if (outstanding) {
    return "running";
  }
  return "no result";
}
```

### An answer

`role: "assistant"` has `text`, and `failure` when the Turn failed.

- A failed answer keeps the text streamed before the failure. `text` can be `""` when nothing streamed.
- `failure` is the reason of the failed Turn, such as `modelFailed` or `cancelled`: see [When a Turn fails](statuses-and-errors.md#when-a-turn-fails). It is never `aborted`: a Turn whose wait your page ended adds no failed answer.
- `failureDetail` says why the model failed, for `modelFailed` only: see [Why the model failed](statuses-and-errors.md#why-the-model-failed).
- `failure` never holds a refusal code. A refused Turn has `failure: "refused"`, and its code, such as `turnInProgress`, is the `message` of the `error` status.

The example gives the failure line of an answer from this provider `role="alert"`, so a screen reader announces it when the Turn fails. A failed answer from the history, such as in a reopened Conversation, is not announced.

```tsx
function announced(message: Message): "alert" | undefined {
  if (message.source === "currentClient") {
    return "alert";
  }
  return undefined;
}
```

## The status notice

```tsx
export function TranscriptNotice({ status, code, retryAt, isReplying, last }: { status: ConversationStatus; code?: string; retryAt?: string; isReplying: boolean; last?: Message }) {
  const notice = noticeOf(status, code, retryAt);
  if (notice === undefined) {
    return null;
  }
  if (notice.failure !== undefined && (isReplying || (last?.role === "assistant" && last.failure === notice.failure))) {
    return null;
  }
  return <p role={notice.role}>{notice.text}</p>;
}
```

```tsx
function noticeOf(status: ConversationStatus, code: string | undefined, retryAt: string | undefined): { role: "alert" | "status"; text: string; failure?: string } | undefined {
  if (status === "error") {
    return { role: "alert", text: failureSentence(code), failure: code };
  }
  if (status === "attestation_failed") {
    return { role: "alert", text: failureSentence("attestationFailed"), failure: "attestationFailed" };
  }
  if (status === "limit") {
    return { role: "status", text: `You reached the usage limit. ${tryAgain(retryAt)}` };
  }
  if (status === "unavailable") {
    return { role: "status", text: `The assistant is unavailable right now. ${tryAgain(retryAt)}` };
  }
  return undefined;
}
```

```tsx
function tryAgain(retryAt: string | undefined): string {
  if (retryAt === undefined) {
    return "Try again in a moment.";
  }
  return `Try again after ${new Date(retryAt).toLocaleString()}.`;
}
```

A failed Turn also changes the status, and the notice must not repeat what the answer already says:

- Most reasons set `error`, with the reason as `message`, or the refusal code for `refused`. The notice shows nothing while the last message is the failed answer with that same code. A refusal shows its code's sentence, which says more than the line under the answer. Another operation that fails later shows its own notice.
- `attestationFailed` sets `attestation_failed`. The notice shows nothing while the last message is the failed answer that reports it.
- A connection reason (`busy`, `channelFailed`, `requestRejected`, `responseLost`, `streamBroken`) sets no `error`: the status is the client's, `unavailable`, and the notice shows it with its retry time under the line of the answer. A refusal with a 5xx status sets no `error` either.
- `cancelled` changes no status.

While the next answer streams, the `error` status still holds the previous failure until a Turn succeeds, so the notice waits. `limit` and `unavailable` always show, with when to try again. For every status, see [Statuses and errors](statuses-and-errors.md#statuses).

## Default sentences

`failureSentence(code, overrides?)`, from `@usewisp/embed-react/failureSentences`, gives a short English sentence for a failure code: the `failure` of an answer, or the `message` of the `error` status.

- It knows every reason of a failed Turn, and every refusal code of [Refusal codes](statuses-and-errors.md#refusal-codes) and of [Documents](documents.md#refusals).
- A code that it does not know, or no code, gives `fallbackFailureSentence`.
- `overrides` maps a code to your own sentence, and wins over the default one. Pass your translations, or a sentence for a code of your own, such as `failureSentence(message.failure, { modelFailed: "Le modèle s'est arrêté. Réessaie." })`.
- `defaultFailureSentences` holds every default sentence, by code.

## Message identity

An unchanged message keeps its object. When `messages` changes, every message whose fields did not change is the same object as before, also when the stored history replaces the messages, and `messages` itself stays the same array when no message changed. So `memo` on the component of one message, as `TranscriptMessage` above, renders again only the messages that changed.

A message whose fields changed is a new object. This is the case when the stored history replaces a message that this page sent: the message gets `messageID` and `createdAt`.
