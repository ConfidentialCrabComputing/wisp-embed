---
description: "From nothing to a first answer in your product: an Organization, an Assistant, one backend route and one React component."
sidebar_label: "Quick start"
---

# Quick start

Five steps to a first answer in your product, then a sixth for the first Client Tool. New to the terms? Read [How it works](concepts.md) first: it takes two minutes.

**Using an AI coding agent?** Give it [agent-guide.md](agent-guide.md) instead: the same integration in one self-contained file.

## What you need

- A backend that knows who is signed in, with a secret store.
- A React 18.3 or 19 frontend. Other frameworks use the [JavaScript SDK](javascript-sdk.md).
- Node.js for the backend package.

## 1. Create the Organization

1. Open the Console at `https://embed.usewisp.io` and sign up.
2. Select **Create an Organization** and give it a name.
3. **Save your keys.** The Console makes two key files in your browser. Download `enrollment-key.pem` and `recovery-key.pem`, then tick **I saved both files**. Nothing is sent before that.
4. Add a passkey when the Console offers it, or skip the step.
5. The last step shows the **API key** once, with the Organization ID. Copy the API key to your backend's secret store.
6. **Wait for Wisp's approval.** Wisp reviews the request, sets your monthly token limit and approves the Organization.

Until Wisp approves, the Console shows a waiting screen and the API key answers 403 `organizationPendingApproval`. After the approval, the key works with no action from you.

Keep `enrollment-key.pem` safe and `recovery-key.pem` offline: [Create your Organization](organization.md) says what each one is for. The same page has the command-line way, for a team that does not want its keys made in a web page. An Organization made that way must be linked to the Console before its first Turn: until then, every Turn and dictation answers 403 `organizationNotLinked`.

## 2. Create an Assistant

In the Console, open **Assistants**, select **New Assistant**, and fill in:

| Field | Example |
|---|---|
| Name | `help-staging` |
| Prompt template | `You help {{firstName}} use the Acme project tracker. Decline anything unrelated to it.` |
| Tokens per End User per day | `100000` |
| Concurrent Turns per End User | `1` |
| Retention (minutes) | `60` |
| Allowed origins | `http://localhost:3000`, or wherever your development page is served |

Keep the model that is selected, and select **Save Assistant**. [Assistants](assistants.md) explains every field.

Your code needs the **Assistant ID**. Once the Assistant is saved, the editor shows it under the Assistant's name: select **Copy** next to it. Your backend can also read it with `GET /v1/assistants`, through `server.request` as [Backend API](api.md#calling-the-api) shows.

## 3. Install the packages

The backend needs:

```sh
npm install @usewisp/embed-server @usewisp/embed-protocol
```

The frontend needs:

```sh
npm install @usewisp/embed-react @usewisp/embed-sdk @usewisp/embed-protocol
```

## 4. Add the Session Token route to your backend

The browser never holds the API key. It asks your backend for a Session Token, and your backend mints one for the user it has signed in.

```ts
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import type { ServerClient } from "@usewisp/embed-server/serverClient";

export interface SignedInUser {
  userID: string;
  firstName: string;
}

export async function sessionTokenFor(server: ServerClient, assistantID: string, user: SignedInUser): Promise<SessionToken> {
  return server.mintSessionToken({ assistantID, endUserID: user.userID, promptVariables: { firstName: user.firstName } });
}

export async function answerSessionTokenRequest(server: ServerClient, assistantID: string, user: SignedInUser | undefined): Promise<Response> {
  if (!user) {
    return new Response(null, { status: 401 });
  }
  const token = await sessionTokenFor(server, assistantID, user);
  return new Response(JSON.stringify(token), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
```

- Mount `answerSessionTokenRequest` behind your own authentication, for example at `POST /api/wisp/session-token`.
- `server` is one client for the whole process: `createServerClient({ serviceURL: "https://api.embed.usewisp.io", apiKey: process.env.WISP_EMBED_API_KEY ?? "" })`, imported from `@usewisp/embed-server/serverClient`.
- **`endUserID` and the Prompt Variables come from your session**, never from anything the browser sends. This is what keeps one user out of another's history.

More in [Session Tokens](session-tokens.md).

## 5. Add the panel to your frontend

```tsx
import { useState } from "react";
import type { FormEvent } from "react";
import { sessionTokenSchema } from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import { useConversation } from "@usewisp/embed-react/useConversation";

const serviceURL = "https://api.embed.usewisp.io";

async function getSessionToken(): Promise<SessionToken> {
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
```

Open your page, type a message, and the answer streams in. If nothing comes back, see [Statuses and errors](statuses-and-errors.md#common-problems).

The component is the whole integration: the provider holds the connection, and `useConversation()` gives the messages and the actions. [The React panel](react.md) covers the rest.

## 6. Add a Client Tool

A Client Tool is a function of your page that the model may ask to run. First describe it on the Assistant: in the Console's editor, select **Add Client Tool**.

| Field | Example |
|---|---|
| Name | `createTask` |
| Description | `Creates a task in one project. The End User confirms it first.` |
| Parameters (JSON Schema) | `{"type":"object","properties":{"projectID":{"type":"string"},"title":{"type":"string"}},"required":["projectID","title"],"additionalProperties":false}` |
| Timeout (seconds) | `120` |

Then handle it inside the provider:

```tsx
useConversationClientTool("createTask", async (args, { signal }) => {
  const task = taskDraftOf(args);
  const accepted = await props.confirmTask(task, signal);
  signal.throwIfAborted();
  if (!accepted) {
    throw new ToolDeclined();
  }
  return props.createTask(task, signal);
});
```

- `useConversationClientTool` comes from `@usewisp/embed-react/useConversationClientTool`, and `ToolDeclined` from `@usewisp/embed-sdk/toolRound`.
- `confirmTask` is your own confirmation card. It shows the real `projectID` and `title` of the call, and closes when `signal` aborts. The helper `confirmWithSignal` in [Confirm with the call's signal](client-tools.md#confirm-with-the-calls-signal) does this for your own card.
- `createTask` calls your own API as the signed-in user, so your usual permission checks apply.

Ask the assistant to create a task, and your card appears. [Client Tools](client-tools.md) explains the rules.

## Next

- Give the assistant your documents: [Knowledge Base](knowledge-base.md).
- Tell it what the user is looking at: [Page context](page-context.md).
- Show limits and failures properly: [Statuses and errors](statuses-and-errors.md).
- Invite your team: [Members and passkeys](members.md).
- Before production, go through the [go-live checklist](go-live.md).
