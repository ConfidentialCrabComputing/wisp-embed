---
description: "Let the model act through functions of your page: define a Client Tool, handle it in the browser, confirm changes, and read every outcome."
sidebar_label: "Client Tools"
---

# Client Tools

A Client Tool is a function of your page that the model may ask to run. This is how an Assistant does things: reads an order, fills a form, creates a task, draws on a chart.

The model only asks. Your code runs the function in the End User's browser, in the End User's own session, and your API checks permissions as it always does. Wisp Embed runs no tool and reaches none of your systems. So you decide what is safe to offer, one function at a time. A page without a backend has no signed-in End User for your API to check: [On a page without a backend](#on-a-page-without-a-backend) says what applies then.

## 1. Define the tool on the Assistant

In the Console's editor, select **Add Client Tool**. Over the API, it is an item of `clientTools`:

```json
{
  "name": "createTask",
  "description": "Creates a task in one project. The End User confirms it first.",
  "parameters": {
    "type": "object",
    "properties": { "projectID": { "type": "string" }, "title": { "type": "string", "minLength": 1, "maxLength": 200 } },
    "required": ["projectID", "title"],
    "additionalProperties": false
  },
  "timeoutSeconds": 120
}
```

| Field | Meaning |
|---|---|
| `name` | What your code handles. Letters, digits, `_` and `-` |
| `description` | Tells the model when to call the tool. Write it as you would brief a colleague |
| `parameters` | A JSON Schema of the arguments. The service checks every call against it before your code runs |
| `timeoutSeconds` | How long a call may take, 1 to 120, 30 by default. It includes the time the End User needs to confirm |

A precise description and a strict schema are the best ways to get correct calls. The accepted JSON Schema subset is in the [Assistant document reference](assistant-document.md#client-tools).

## 2. Handle it in the page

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

`useConversationClientTool` comes from `@usewisp/embed-react/useConversationClientTool`, and `ToolDeclined` from `@usewisp/embed-sdk/toolRound`.

- **Return** any JSON value: the model reads it as the result.
- **Throw** an error: the model reads its message and can explain or try again.
- **Throw `ToolDeclined`** when the End User refuses: the model learns that nothing was done.
- **`signal`** is aborted when the call stops: it times out, or the End User sends a new message, for example. Pass it to your `fetch` and to your confirmation, and check it after the confirmation, as in [Confirm with the call's signal](#confirm-with-the-calls-signal).

Register each name once, in a component that stays mounted while the panel is open. A tool with no handler in the page answers the model with an error.

### Confirm with the call's signal

A confirmation waits for the End User, often after a lookup that builds the card. The call can stop at any moment of that wait: it times out, the End User sends a new message or stops the reply, the page starts another Conversation, or the provider unmounts. Then `signal` is aborted. A listener added to a signal that is already aborted never runs, so a card shown late stays on screen for a call that is over. Its answer counts for nothing, and accepting it still creates the task when `createTask` does not pass `signal` on.

This helper shows a confirmation and settles with the answer. It checks `signal.aborted` before it shows anything, adds its listener with `{ once: true }` before it shows the card, hides the card when the signal aborts, and removes its listener once the End User answers. Your `show` function must throw before it puts anything on screen, and the hide function it returns must not throw:

```tsx
export function confirmWithSignal(show: (answer: (accepted: boolean) => void) => () => void, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    let settled = false;
    let hide = () => {};
    const settle = (finish: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", stop);
      finish();
      hide();
    };
    const stop = () => settle(() => reject(signal.reason));
    signal.addEventListener("abort", stop, { once: true });
    try {
      hide = show((accepted) => settle(() => resolve(accepted)));
    } catch (error) {
      settle(() => reject(error));
      return;
    }
    if (settled) {
      hide();
    }
  });
}
```

The handler reads the project first, then asks. This block and the one above are excerpts of `packages/react/examples/taskConfirmation.tsx`, which also has the types, the imports and the card. It calls `signal.throwIfAborted()` after each `await`, so a call that stopped during the lookup or during the confirmation creates nothing, even with a confirmation step that does not check `signal` itself:

```tsx
export function useTaskCards() {
  const [cards, setCards] = useState<TaskCard[]>([]);
  const nextCardID = useRef(0);
  const confirmTask = useCallback(
    (task: TaskDraft, project: Project, signal: AbortSignal) =>
      confirmWithSignal((answer) => {
        nextCardID.current += 1;
        const card: TaskCard = { cardID: nextCardID.current, task, project, answer };
        setCards((shown) => [...shown, card]);
        return () => setCards((shown) => shown.filter((other) => other.cardID !== card.cardID));
      }, signal),
    [],
  );
  return { cards, confirmTask };
}

export function TaskTools(props: TaskToolProps) {
  const { cards, confirmTask } = useTaskCards();

  useConversationClientTool("createTask", async (args, { signal }) => {
    const task = taskDraftOf(args);
    const project = await props.readProject(task.projectID, signal);
    signal.throwIfAborted();
    const accepted = await confirmTask(task, project, signal);
    signal.throwIfAborted();
    if (!accepted) {
      throw new ToolDeclined();
    }
    return props.createTask(task, signal);
  });

  return (
    <>
      {cards.map((card) => (
        <TaskConfirmation key={card.cardID} card={card} />
      ))}
    </>
  );
}
```

- **One card per call.** Up to five calls of one round can wait for the End User at the same time, so the page keeps a list of cards, not one.
- **Throw, do not finish the work.** After a stop, a result returned within two seconds is still kept, as [How a call ends](#how-a-call-ends) says. A task created after the stop could reach the model as if the End User had confirmed it in time. A throw keeps the outcome of the stop, so the model offers to check instead. If the stop comes while `createTask` runs, `createTask` decides: a request that `signal` aborts ends the call with the outcome of the stop, and a result that still arrives within the two seconds is kept, because the task exists.
- **The card itself** is `TaskConfirmation`, a group with the real title and `projectID` of the call, the project's name, and two buttons. The whole file is `packages/react/examples/taskConfirmation.tsx` in the repository.

## 3. Follow the rules

The service cannot check these, and each one matters. The reasons are in the [integration requirements](integration-requirements.md).

- **Confirm every change.** A tool that creates, sends, pays or deletes first shows the End User a card built from the real arguments of the call, not from the model's description of them.
- **Call your own API as the End User.** Your API checks permissions on every call. The tool list and the prompt are not permission checks.
- **Return only what the model needs.** Whatever the model reads can appear in its answer.
- **A read-only tool sends its arguments nowhere but your own API.** No third-party search, analytics or logging.

## On a page without a backend

On a public Assistant (`noBackend` mode), no backend signs the End User in. Your API cannot check the permissions of an End User it does not know, so the rule "Call your own API as the End User" has nothing to check. These apply instead:

- **The service still checks the arguments.** Every call is checked against the tool's JSON Schema before your code runs. The service does not run your handler and checks no permission.
- **Offer only what any visitor may do.** A handler runs with the rights of the page, which are the same for every visitor. Anyone can make the model call any declared tool with any arguments that fit its schema, from your page or from a script with a Browser Key of its own.
- **Your API treats the call as anonymous.** A handler that calls an API of yours reaches it as any public request does. That API applies its own rules to an anonymous caller and returns only what any visitor may read.
- **Prefer tools that read public data or change only the page**, such as filling a form or drawing a chart. In the [dapp example](static-sites.md#the-dapp-example), `getPortfolio` takes no arguments and reads only the public balance of the wallet connected in the page.
- **The other rules stay.** Confirm every change on a card, return only what the model needs, and keep the arguments of a read-only tool away from third-party search, analytics and logging.

## How a call ends

Every call ends with exactly one outcome, which the model reads:

| Outcome | When | What the model does |
|---|---|---|
| `ok` | The handler returned | Uses the result |
| `error` | The handler threw, the arguments were invalid, no handler exists, or the call was not run because the End User sent a new message before it started | Explains, or corrects the call |
| `declined` | The handler threw `ToolDeclined` | Knows that nothing changed |
| `timed_out` | The call passed its timeout | Does not claim success or failure. Offers to check |
| `cancelled` | The End User sent a new message during the call | The same |
| `interrupted` | The page was reloaded or closed during the call, or while the call waited for its place | The same |

After a timeout or a new message, your handler has two more seconds to return. A result that arrives in that time is kept.

A call with invalid arguments never reaches your handler: the model gets the list of what is wrong and can call again.

## Rounds

The model may ask for several calls at once, up to 64. A page on an older SDK, which runs every handler of a round at once, gets at most 16. The page runs at most five handlers of one round at the same time, in the order of the calls: the next call starts when a running call has its outcome. Each call's timeout starts when its handler starts, not when the round arrives. So a round of many slow calls takes longer than its slowest call: five confirmation cards that wait for the End User hold all five places. Do not make a handler wait for another call of the same round: the sixth call does not start before one of the first five has its outcome. The page sends all results back in one step, in the order of the calls. Then the model answers, or asks for more: at most 8 such rounds for one message of the End User.

The results of one round share 512 KB. Each result is cut at 32 KB, or, in a round of more than 16 calls, at 512 KB divided by the number of calls: 8 KB each in a round of 64. A cut result carries a note that asks the model for a narrower query. If the results still do not fit the model's context with the rest of the Conversation, the service stores them and the Turn fails `contextTooLong`. Return only what the model needs.

A call that has no handler, or that the service refused, does not take one of the five places. In `messages`, every call of a round shows as running until the results of the whole round arrive, so a call that waits for its place looks like a running call.

When the End User sends a new message during a round, the running handlers are stopped as described above. A call that waits for its place never starts: its outcome is `error`, "The tool was not run". The model then knows that nothing happened for that call. The page never runs a call again by itself.

The limit counts the calls that the page waits for. A handler that ignores its `signal` can keep running after its call is stopped. After a timeout, its place goes to the next call two seconds later. Stop your work when the signal aborts, so that no more than five handlers of one round work at the same time.

### Refuse a send while a reply runs

A message sent during a reply waits for it, and stops its running round as described above. To refuse the second message instead, send with `trySendUserMessage(text, { images?, documents? })` of `useConversation()` or `useConversationControls()`. It decides when you call it, not from the last render. So two sends in the same event cannot both pass, as they can behind a check of `isReplying` or `status`. It resolves `{ status: "busy" }` at once when:

- a message of the open Conversation is on its way: it waits, uploads, streams its answer or runs its Client Tool rounds, or its answer failed, a Stop that only the page could make included, until the history shows that its Turn ended. A history read that fails without a retry ends that wait too, with the `error` status, and so do a newer `sendUserMessage()`, a `startSession()` and a provider that attaches a new client, which reads the history again;
- the open Conversation loads its messages, or follows a reply that it found running when it opened, from another tab for example. A reply that another tab starts later is not seen;
- `resumeLatestConversation()` runs, or a `sendUserMessage()` waits for it.

A refused send sends nothing, checks nothing and stops nothing. `{ status: "busy" }` is not a failed Turn and not the `busy` reason of a failed outcome, which is a busy service: it sets no `error` status, calls no `onError` and adds no message. In every other case, `trySendUserMessage()` works like `sendUserMessage()`, and throws the same way before `startSession()`. A Contextual Update that waits does not make the Conversation busy. A Conversation whose messages cannot load stays busy while the read is tried again: `status` then tells why.

With the [JavaScript SDK](javascript-sdk.md), `conversation.trySendMessage(text, options?)` refuses the same way for the work of its client: a message of that client for that Conversation that is on its way, or a stale round that `read()` closes, from the moment the close starts. While `read()` still fetches the record, nothing is refused. It does not see a reply that another tab or device runs.

`trySendUserMessage()` and `trySendMessage()` need `@usewisp/embed-react` and `@usewisp/embed-sdk` 0.5.0 or later.

## Show the calls

A round appears in `messages` as an item with `role: "tools"`:

```tsx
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
```

`text` is what the model wrote before it asked for the calls: show it above them. Each call carries its `name`, its `arguments` and, once it ended, its `outcome`. `Message` comes from `@usewisp/embed-react/conversationStore`. For every field and a complete transcript, see [Render the transcript](transcript.md).

## Bounds

| What | Bound |
|---|---|
| Client Tools per Assistant | 128 |
| Calls in one round | 64, or 16 with an older SDK that runs every handler at once |
| Rounds per message | 8 |
| One result | 32 KB as JSON, or, in a round of more than 16 calls, 512 KB divided by the number of calls. A longer one is cut, and the model is asked to make a narrower query |
| Timeout | 1 to 120 seconds |
