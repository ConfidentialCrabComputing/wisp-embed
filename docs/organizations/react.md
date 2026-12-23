---
description: "The React package: the provider, the useConversation hook, sessions, messages and streamed replies, and the rules the provider needs."
sidebar_label: "The React panel"
---

# The React panel

`@usewisp/embed-react` gives a provider and hooks. It ships no interface: you build the panel, the [command bar](#a-command-bar-in-the-header) or the button yourself. It works with React 18.3 and 19.

```sh
npm install @usewisp/embed-react @usewisp/embed-sdk @usewisp/embed-protocol
```

The packages have no root import. Import each name from its own path, as the examples do.

## The smallest panel

```tsx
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
```

The [quick start](quick-start.md#5-add-the-panel-to-your-frontend) has the same code with its imports and `getSessionToken`.

## The provider

`ConversationProvider` from `@usewisp/embed-react/conversationProvider`:

| Prop | Meaning |
|---|---|
| `serviceURL` | `https://api.embed.usewisp.io` |
| `assistantID` | The Assistant of this environment |
| `endUserKey` | Optional, from 0.5.0. The ID of the signed-in End User, from your backend. Another value mounts the provider again, with a new client and an empty view. See [Follow the signed-in End User](#follow-the-signed-in-end-user) |
| `getSessionToken` | An async function that asks your backend for a [Session Token](session-tokens.md) and returns the whole object. Leave it out only for an [Assistant without a backend](static-sites.md) (`noBackend`) |
| `browserKey` | Optional, `true` only. With `getSessionToken`, for an Assistant in `browserKey` mode: the client also proves the Browser Key of this browser. See [One history per browser](session-tokens.md#one-history-per-browser) |
| `browserKeyScope` | Optional. Selects a Browser Key of its own in this browser, for example [one per wallet](#one-history-per-wallet). Only without `getSessionToken`, or with `browserKey` |
| `browserKeyStore` | Optional. Where the client keeps the Browser Key. The default is the page's IndexedDB store, `defaultKeyStore()` from `@usewisp/embed-sdk/browserKeyStore`. Use another store for tests or a page without IndexedDB, and give it a stable identity |
| `onBrowserKeyStorageUnavailable` | Optional. Called once per client when the browser did not keep the Browser Key in time. The Conversations of this visit may not come back after a reload |
| `fetch` | Optional. The `fetch` function of the client. Give it a stable identity: a module-level function or `useCallback` |
| `verification` | Optional. `"off"` skips the check of the service. See the rules below |
| `onMessage` | Optional. Called with `{ message, role, turnID? }` for each message the End User sends and each completed answer |
| `onStatusChange` | Optional. Called with `{ status }` when the [status](statuses-and-errors.md) changes |
| `onError` | Optional. Called with `(message, context?)` when an operation fails |

Four rules:

- **Give the provider the signed-in End User**: `endUserKey={endUserID}`, from 0.5.0, or `key={endUserID}`. When the End User changes, the provider mounts again, and nothing carries over from one End User to the next.
- **Keep it mounted while the user works.** Unmounting it closes the connection and stops a streaming reply.
- **Never pass `verification="off"` in production.** It skips the check of the service, and the SDK accepts it only on `localhost`.
- **Render no provider until the token source is ready.** See below.

The Browser Key props need the packages at 0.5.0 or later. The [access modes](static-sites.md#choose-an-access-mode) page tells you which mode your Assistant uses.

### Render no provider until the token source is ready

A provider without `getSessionToken` uses a Browser Key, as for an Assistant without a backend. This is true even for one render. If your page renders the provider with `getSessionToken={undefined}` while its authentication loads, the client of that render asks the public route of the service for its Session Token. For an Assistant with a backend, the service refuses with 409 `sessionTokenRequired`, and each request of that client that needs a token fails with this refusal. Render no provider until your token source is ready:

```tsx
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
```

For an Assistant in `browserKey` mode, add the `browserKey` prop to this provider. Each Conversation then opens only for this End User in the browser that created it: see [One history per browser](session-tokens.md#one-history-per-browser).

### One history per wallet

Without a backend, the pages of one origin in one browser profile share one Browser Key for an Assistant, so they share one history. A dapp can give each wallet its own history with `browserKeyScope`. When the wallet disconnects, render no provider: a provider without a scope uses the default key, whose history belongs to no wallet.

```tsx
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
```

- Give the same value for the same wallet each time. The provider compares the scope as it is, so write the address in lowercase. Put the chain in the scope when one address must not share a history across chains.
- A new scope is another End User: the provider mounts its children again by itself. You do not need a `key`.
- The provider refuses an empty scope. It also refuses a scope with `getSessionToken` and without `browserKey`. It throws from its effect, and an error boundary catches the error. So never write `browserKeyScope={address ?? ""}`: render no provider instead.
- The scope is not authentication. It does not prove that the visitor owns the wallet, and the provider asks for no wallet signature. Anyone who uses the same browser profile can select any address and read the history of that scope.
- The scope stays in the browser: the client never sends it. IndexedDB keeps its SHA-256 digest without a salt, so anyone with the browser profile who knows an address can tell whether that scope was used there.

[Without a backend](static-sites.md#one-history-per-wallet) explains the wallet scope, and [the Browser Key](static-sites.md#the-browser-key) explains how the browser keeps the key and when it loses it.

### What a prop change does

| Change | What the provider does |
|---|---|
| `onMessage`, `onStatusChange`, `onError`, `onBrowserKeyStorageUnavailable` or another `getSessionToken` function | Nothing. It reads them at each call |
| `browserKeyStore` when the client uses no Browser Key (`getSessionToken` without `browserKey`) | Nothing. The store is not used |
| `fetch` or `verification` | Replaces the client. The open Conversation stays open, but a streaming reply and a dictation stop |
| `serviceURL` or `assistantID` when the client uses no Browser Key, or a `serviceURL` with the same origin | Replaces the client, as above |
| With a Browser Key: `browserKeyScope`, `browserKeyStore`, the origin of `serviceURL`, or `assistantID` | Another history: another End User without a backend, or the same End User with another Browser Key in `browserKey` mode, whose usage and limits stay shared across keys. The provider mounts its children again with a new client, and the view starts empty. The Turn, the upload, the dictation and the Client Tool results of the previous client end with it |
| Adding or removing `getSessionToken` or `browserKey` | Another history, as above |
| `endUserKey` | Another End User, as above. Use it to follow the signed-in End User |
| `key` | The same as `endUserKey` |

An inline `fetch` arrow is a new function at each render, so it replaces the client at each render. An inline `createMemoryKeyStore()` is a new store at each render, so with a Browser Key it mounts the children again at each render.

### Follow the signed-in End User

This section needs `@usewisp/embed-sdk` and `@usewisp/embed-react` 0.5.0 or later. The page can miss a change of the signed-in End User: another tab can sign out, or sign in as another End User. Your backend then has no token for the End User of the open Conversation. Tell the provider with a `SessionTokenSourceError` from `@usewisp/embed-sdk/client`:

| `kind` | When to throw it |
|---|---|
| `signedOut` | Nobody is signed in any more |
| `endUserChanged` | Another End User is signed in |

This token source sends the End User ID that the page knows. Your backend answers 401 only when nobody is signed in, and 409 when another End User is signed in. A sign-in that your backend can still refresh is not a 401 here: refresh it first, since a 401 ends the open Conversation:

```tsx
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
```

The backend route compares the header with the signed-in End User. It never mints a token for the ID of the header, which it reads encoded, as the page sends it. A request without the header, from a page that does not send it yet, gets its token as before:

```ts
export async function answerFollowedSessionTokenRequest(server: ServerClient, assistantID: string, endUser: SignedInUser | undefined, request: Request): Promise<Response> {
  if (!endUser) {
    return new Response(null, { status: 401 });
  }
  const expected = request.headers.get("x-expected-end-user-id");
  if (expected !== null && expected !== encodeURIComponent(endUser.userID)) {
    return new Response(null, { status: 409 });
  }
  const token = await sessionTokenFor(server, assistantID, endUser);
  return new Response(JSON.stringify(token), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
```

When `getSessionToken` throws a `SessionTokenSourceError`, also during the renewal that runs without a request:

- The provider ends the open Conversation, as `endSession()` does, empties `messages` and `reply`, and cancels a dictation under way. The microphone stops at once; without a token the client cannot tell the service, so the service ends a realtime dictation when no more audio arrives. A send that waits for this token ends with the reason `aborted`. A Turn that already runs on the service is not cancelled: the provider has no token to ask for it.
- The status is `error`, with the `kind` as `message`, even over a `limit` or `unavailable` status. [`failureSentence(message)`](transcript.md#default-sentences) gives a sentence for each kind. The status stays until `getSessionToken` returns a token again, or a later operation succeeds or fails with another code.
- `onError` gets `(kind, error)` once for each error that `getSessionToken` throws. Requests that fail with the same error do not call `onError` again.
- Load your sign-in state again. When it holds another End User, the new `endUserKey` mounts the provider again with an empty view. Until then, each new request calls `getSessionToken` again.

Any other error of `getSessionToken` keeps the usual [`unauthenticated`](statuses-and-errors.md#when-a-turn-fails) failure. The provider recognizes the error by its name and kind, also when the page's copy of `@usewisp/embed-sdk` is not the provider's: `isSessionTokenSourceError(value)` from the same module does the same check. Without React, a request of the SDK client fails `unauthenticated`, and its `cause` holds the error.

### When the client asks for a Session Token

The client asks for its first Session Token when it sends its first request to the service. With `getSessionToken`, it calls your function, also in `browserKey` mode. Without `getSessionToken`, it asks the public route of the service with its Browser Key. That first request waits for the token, then opens the channel and checks the service, so it takes longer than the next ones.

| Mounted or called | Asks for a Session Token |
|---|---|
| `ConversationProvider`, alone | No |
| `useConversationStatus()`, `useConversationControls()`, `useConversationClientTool()` or `useDictation()`, when it mounts | No |
| `useConversation()`, when it mounts | Yes. It reads the Assistant's `capabilities` at once |
| `start()` of `useDictation()` | Yes. It reads the `capabilities` first |
| `stop()` of `useDictation()` | Yes, while a recording runs: it sends the recording, if the clip is within the limits |
| `cancel()` of `useDictation()` | Only for a realtime dictation that has started. Otherwise it sends nothing |
| An action that sends a request: `sendUserMessage()`, `startSession({ conversationID })`, `listConversations()`, `readImage()`, `prepareDocument()`, `removeDocument()`, `deleteConversation()` of a stored Conversation, `sendContextualUpdate()` once the service holds the Conversation, `stop()` while a Conversation is open | Yes. `stop()` reads the Conversation to find a reply that runs elsewhere, even before the first send |
| `resumeLatestConversation()` | Yes, when it lists the Conversations. No when a Conversation is already open, or when this client already found the list empty since the last `endSession()` |
| `sendContextualUpdate()` before the service holds the new Conversation | No. The text waits for the first message that the service stores |
| `deleteConversation()` of the open new Conversation, before its first send | No |
| `startSession()` without a `conversationID`, `startSideConversation()`, `endSession()`, `getID()` | No. They send nothing. With `cancelRunning: true` while a reply runs or a reopened Conversation loads, `startSession()` and `endSession()` send a stop request. A side Conversation uses the token of the provider's client |

After its first token, a client with `getSessionToken` gets a new token two minutes before each token expires, for as long as that client lives and each renewal succeeds. It calls your function each time, even when the End User does nothing. If that call fails, the timer stops, and the next request tries again. A client without `getSessionToken`, which uses only a Browser Key, asks for a new token only when a request needs one.

No provider prop asks for a token by itself. A prop change that replaces the client, as in [What a prop change does](#what-a-prop-change-does), reads again with the new client what the old one had loaded: the `capabilities` once `useConversation()` has mounted under this provider, a reopened Conversation at once, and a new one after its first send. A prop change that gives another history mounts the children again, so a `useConversation()` among them reads the `capabilities` with the new client. A new `getSessionToken` function or new callbacks send nothing.

So a `useConversation()` panel in a header asks for a Session Token on each page load, or each time the header mounts again, and with `getSessionToken` renews it by timer, even when the End User never opens it. Mount the provider on the first open instead.

### Mount the provider on first open

Render the button outside the provider. Mount the provider when the End User first opens the assistant, then keep it mounted and only hide it. The `key` starts the launcher closed again for the next signed-in End User:

```tsx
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
```

The cost is on the first open: the panel shows at once, but the first state or action that needs the service, such as the `capabilities` or a stored Conversation, waits for the Session Token and the check of the service. A hidden provider keeps its connection, its open Conversation and a reply that streams. Unmounting it would stop that reply. After the first open, a hidden provider with `getSessionToken` keeps renewing its token by timer until it unmounts. Hiding does not stop a dictation: call `cancel()` of `useDictation()` when you hide a panel that dictates.

A button that only needs the status or the actions, without `useConversation()`, can stay inside a provider that every page mounts: it asks for no token until the End User acts.

### A command bar in the header

A command bar sits in the site header and shows the answer under it. The file `packages/react/examples/commandBar.tsx` in the repository builds one, from `@usewisp/embed-react` 0.5.0. The blocks below are excerpts: the file also has the imports, the `CommandBarState` type, the plain React context that `useCommandBar()` reads, and `hideOnEscape()`. It takes `serviceURL`, `getSessionToken()` and `useLatestConversation()` from `guidePanels.tsx`, and `Transcript` from `transcriptPanel.tsx`, two example files of the same folder. It splits the bar into two parts:

- `CommandBarRoot` goes in a shared layout that stays mounted across the client-side navigation of its routes, such as `app/layout.tsx` of the Next.js app router, around `{children}`. It holds the draft, the held question and the provider.
- `CommandBar` goes in the header, which can mount again on each page. It renders the field, the buttons and an empty panel. It needs no provider. Render only one `CommandBar` per root.

The root mounts the provider on the first question or the first open, as in [Mount the provider on first open](#mount-the-provider-on-first-open), as a sibling of the page. A new `endUserID` or `assistantID` unmounts it and starts the bar closed and empty again:

```tsx
export function CommandBarRoot(props: { endUserID: string; assistantID: string; children: ReactNode }) {
  const panelID = useId();
  const [owner, setOwner] = useState({ endUserID: props.endUserID, assistantID: props.assistantID });
  const [opened, setOpened] = useState(false);
  const [shown, setShown] = useState(false);
  const [draft, setDraft] = useState("");
  const [held, setHeld] = useState<string>();
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const field = useRef<HTMLInputElement>(null);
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
  const hideFromPanel = () => {
    setShown(false);
    field.current?.focus();
  };
  const dropHeld = () => {
    setHeld(undefined);
    field.current?.focus();
  };
  const bar: CommandBarState = { panelID, draft, held, shown, setDraft, ask, toggle, hide: () => setShown(false), dropHeld, setContainer, field };
  return (
    <CommandBarContext.Provider value={bar}>
      {props.children}
      {opened && (
        <ConversationProvider serviceURL={serviceURL} assistantID={props.assistantID} getSessionToken={getSessionToken}>
          <CommandBarConversation container={container} held={held} onTaken={() => setHeld(undefined)} putBack={putBack} hide={hideFromPanel} />
        </ConversationProvider>
      )}
    </CommandBarContext.Provider>
  );
}
```

The header renders the panel as an empty element and gives it to the root with a callback ref:

```tsx
export function CommandBar() {
  const bar = useCommandBar();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    bar.ask();
  };
  return (
    <div className="commandBar" onKeyDown={hideOnEscape(bar.hide)}>
      <form onSubmit={submit}>
        <input ref={bar.field} aria-label="Ask the assistant" placeholder="Ask about your account" value={bar.draft} onChange={(event) => bar.setDraft(event.target.value)} />
        <button type="submit" disabled={bar.draft.trim() === "" || bar.held !== undefined}>
          Ask
        </button>
        <button type="button" aria-expanded={bar.shown} aria-controls={bar.panelID} onClick={bar.toggle}>
          Conversation
        </button>
      </form>
      <p role="status">{bar.held !== undefined && `Sends next: ${bar.held}`}</p>
      {bar.held !== undefined && (
        <button type="button" onClick={bar.dropHeld}>
          Do not send
        </button>
      )}
      <div ref={bar.setContainer} id={bar.panelID} hidden={!bar.shown} />
    </div>
  );
}
```

Inside the provider, `CommandBarConversation` renders the `Transcript` of [Render the transcript](transcript.md) through `createPortal()` into that panel. The transcript stays inside the provider, so `useConversation()` works, and shows in the header. When navigation mounts the header again, the provider, its open Conversation and a reply that streams stay in the layout, and the transcript shows again in the new panel from the provider's state.

`useLatestConversation()`, from [Reopen the latest Conversation](conversations.md#reopen-the-latest-conversation), reopens the latest Conversation on mount, and each send waits for it. A question waits in the bar, with a button that drops it, while the latest Conversation reopens and loads, a reply found running in it included, and while the bar's own question gets its reply. So a second question never cancels a reply's Client Tool round, as a second send does in [Rounds](client-tools.md#rounds). If the service is unavailable while the history loads, the status is `unavailable`, not `connecting`: the question then leaves the bar, and goes once the history loads. React events bubble from the portal to `CommandBarConversation`, not to the header, so the panel, which a click focuses, handles Escape too, and gives the focus back to the field:

```tsx
function CommandBarConversation(props: { container: HTMLElement | null; held: string | undefined; onTaken: () => void; putBack: (text: string) => void; hide: () => void }) {
  const { status, isReplying, resumeLatestConversation } = useConversation();
  const send = useLatestConversation();
  const sending = useRef(false);
  const mounted = useRef(false);
  const latest = useRef(props);
  const [reopened, setReopened] = useState(false);
  const [, setSettled] = useState(0);

  useEffect(() => {
    resumeLatestConversation()
      .catch(() => undefined)
      .finally(() => setReopened(true));
  }, [resumeLatestConversation]);

  useLayoutEffect(() => {
    latest.current = props;
  });

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    const text = props.held;
    if (text === undefined || sending.current || !reopened || status === "connecting" || isReplying) {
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
  return createPortal(
    <div tabIndex={-1} onKeyDown={hideOnEscape(props.hide)}>
      <Transcript />
    </div>,
    props.container,
  );
}
```

A question comes back to the field when `sendUserMessage()` rejects, after a limit, or after a failed outcome, a refusal included, that sending it again can help, as `classifyTurnOutcome()` tells in [Who ended the Turn](statuses-and-errors.md#who-ended-the-turn). A held question and a newer draft stay after it in the field, and nothing goes until the End User asks again:

```tsx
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
```

## `useConversation()`

From `@usewisp/embed-react/useConversation`, inside the provider.

| State | Meaning |
|---|---|
| `messages` | The Conversation so far, ready to render |
| `reply` | The text of the answer that is streaming now |
| `isReplying` | `true` from a send until its answer ends |
| `isInitializing` | `true` while `resumeLatestConversation()` lists the Conversations, until the latest one starts to reopen, the list is known to be empty, or the resume fails or is aborted. `status` stays `connecting` while its messages load |
| `status`, `retryAt`, `message`, `limitScope` | See [Statuses and errors](statuses-and-errors.md). `limitScope` is the [scope](usage-and-limits.md#when-a-limit-is-reached) of a `limit` status |
| `conversationID` | The open Conversation, or `undefined` |
| `capabilities` | What this Assistant accepts: message size, [images](images.md), [documents](documents.md), [dictation](dictation.md), and realtime dictation with its languages (`realtimeDictation`, `realtimeLanguages`) |

| Action | What it does |
|---|---|
| `startSession()` | Starts a new Conversation and returns its ID. It sends nothing: the first message creates the Conversation |
| `startSession({ conversationID })` | Reopens a stored Conversation and loads its messages |
| `resumeLatestConversation()` | Reopens the End User's latest Conversation. Resolves `"resumed"` or `"empty"`. See [Reopen the latest Conversation](conversations.md#reopen-the-latest-conversation) |
| `sendUserMessage(text, { images?, documents? })` | Sends a message. Resolves with the Turn's outcome when the answer ends |
| `trySendUserMessage(text, { images?, documents? })` | Sends like `sendUserMessage()`, or resolves `{ status: "busy" }` at once and sends nothing while a message of this provider is on its way or the Conversation loads. [Refuse a send while a reply runs](client-tools.md#refuse-a-send-while-a-reply-runs) says which replies count |
| `prepareDocument(file, name)` | Checks one document and uploads it before the message. Resolves with a prepared document. A file the checks refuse throws `InvalidDocument`, sets no `error` status and does not call `onError`. See [Documents](documents.md) |
| `removeDocument(document)` | Deletes a prepared document that no message took. A document the service no longer holds (sent or expired) counts as removed |
| `sendContextualUpdate(text)` | Tells the model what the End User is doing. See [Page context](page-context.md) |
| `listConversations({ cursor? })`, `deleteConversation(id)` | See [Conversation history](conversations.md) |
| `readImage(sequence, position)` | Reads one stored image |
| `endSession()` | Closes the open Conversation in the page. It stays stored |
| `getID()` | The open Conversation's ID, or an empty string |
| `startSideConversation({ contextualUpdates? })` | Starts another Conversation on the same connection and resolves with it. The open Conversation, `messages`, `onMessage` and `onError` do not see it. See [Side Conversations](#side-conversations) |

Start a session before the first send: `sendUserMessage`, `trySendUserMessage`, `sendContextualUpdate` and `prepareDocument` throw without one. While `resumeLatestConversation()` runs, `sendUserMessage` waits for it instead, and `trySendUserMessage` resolves `{ status: "busy" }`. `sendContextualUpdate` and `prepareDocument` do not wait: they throw until the Conversation opens.

A second `sendUserMessage()` during a reply waits for it and stops its Client Tool round. To refuse it instead, use `trySendUserMessage()`: [Refuse a send while a reply runs](client-tools.md#refuse-a-send-while-a-reply-runs).

## Side Conversations

Use a side Conversation for work that the open Conversation must not carry, such as reading a long document once. `startSideConversation()` starts it on the provider's connection: there is no second client, so no second handshake and no second check of the service.

It resolves with the [JavaScript SDK](javascript-sdk.md#the-client)'s `Conversation`: send with `sendMessage`, attach documents with `prepareDocument`. It waits for the provider's connection, and rejects with `aborted` after the provider unmounts.

- Its messages and replies are not in `messages`, and its outcomes and failures do not call `onMessage` or `onError`.
- `status` and `onStatusChange` follow the shared connection, so a side Turn that meets a [limit](usage-and-limits.md) or an unavailable service changes them too.
- Its Turns count toward the End User's usage and concurrent-Turn limits like any other Turn.
- It runs the provider's [Client Tools](client-tools.md). A handler cannot tell a side Turn from a Turn of the open Conversation.
- When the provider opens a new connection (remount, or a different `serviceURL`, `assistantID`, `fetch` or `verification`), the side Conversation stops: `sendMessage` and `delete()` end with `aborted`. Start a new one. A side Conversation stored before the change stays until the Assistant's retention removes it, or until you delete it with `deleteConversation(side.conversationID)`.

The first upload or message stores the side Conversation like any other. When you no longer need it and its own calls have settled, call `side.delete()`. It waits for the send and the uploads that run, deletes the side Conversation from the service, and drops its documents from the page. It resolves when nothing stored the side Conversation. A failed deletion rejects, sets no `error` status and calls no `onError`; call `side.delete()` again to retry. From the call of `delete()`, even when it fails, the side Conversation refuses messages, new documents and Contextual Updates with `aborted`. A message or upload that you cancel with its signal ends at once, but its request can still reach the service after the deletion and store the side Conversation again: to be sure that it is gone, let them end without cancelling them. The example below ignores a failed deletion, so that it does not hide the outcome of the Turn. A side Conversation that you do not delete stays in the End User's history until the Assistant's retention removes it.

```tsx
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
```

## Messages

Each item of `messages` has a stable `key` and a `role`:

| `role` | Fields | What it is |
|---|---|---|
| `"user"` | `text`, `images`, `documents` | A message of the End User. `documents` holds the description of each attached document |
| `"assistant"` | `text`, `failure?`, `failureDetail?` | An answer. A failed Turn keeps the text streamed before the failure, with `failure` set to its reason and, for `modelFailed`, `failureDetail` set to [its detail](statuses-and-errors.md#why-the-model-failed) |
| `"tools"` | `text`, `calls`, `outstanding` | A round of Client Tool calls, with each call's name, arguments and outcome. See [Client Tools](client-tools.md#show-the-calls) |

Each item also has a `source` that does not change:

| `source` | What it is |
|---|---|
| `"currentClient"` | A message the End User sent from this provider, and the rounds and the answer of its Turns. It stays `"currentClient"` when the stored history replaces the messages |
| `"history"` | Every other message: a reopened Conversation, a Turn sent from another page, another tab or before a reload, including one that this provider follows until it ends, and a Turn that closes a round left without results before a message goes out |

Use it to animate or to mark as unread only the messages of this provider, without a set of keys seen at mount.

From `@usewisp/embed-react` 0.5.0, an unchanged message keeps its object, also when the stored history replaces the messages, so `memo` per message works. To render every role and field, failed answers and the status, see [Render the transcript](transcript.md).

While an answer streams, show `reply` after the messages. When it ends, the answer is in `messages` and `reply` is empty.

`sendUserMessage` resolves with one of three outcomes:

| Outcome | Meaning |
|---|---|
| `{ status: "completed", text }` | The answer |
| `{ status: "failed", reason, endedBy, detail?, partialText?, cause? }` | The Turn failed. See [the reasons](statuses-and-errors.md#when-a-turn-fails) and [the details](statuses-and-errors.md#why-the-model-failed). `cause` is set on an `unauthenticated` that `getSessionToken` caused |
| `{ status: "limit", scope, retryAt }` | A [limit](usage-and-limits.md) was reached |

## Render replies safely

Replies are Markdown, and the package does not render them. Show them as plain text, or render the Markdown **without raw HTML and without loading images or anything else from outside your own origins**. Links stay links that the user clicks. The reason is in the [integration requirements](integration-requirements.md#5-render-replies-without-raw-html-or-outside-resources).

## Smaller hooks

- `useConversationStatus()` from `@usewisp/embed-react/useConversationStatus`: only `{ status, message?, retryAt?, limitScope? }`. A component that shows a banner re-renders only when the status changes.
- `useConversationControls()` from `@usewisp/embed-react/useConversationControls`: only the actions, which never change.
- `useConversationClientTool(name, handler)`: see [Client Tools](client-tools.md).
- `useDictation()`: see [Dictation](dictation.md).

## Develop locally

Serve your page on `localhost` and use the real service: add your local origin, such as `http://localhost:3000`, to the allowed origins of your staging Assistant.

## Coming from `@elevenlabs/react`

Names and shapes follow `@elevenlabs/react` where the idea is the same: `ConversationProvider`, `useConversation`, `startSession`, `sendUserMessage`, `sendContextualUpdate`, `useConversationClientTool`. The difference is that Wisp Embed is turn-based text, not a voice session: nothing runs between messages, and `messages`, `reply` and the history are kept for you.
