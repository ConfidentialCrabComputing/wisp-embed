---
description: "Tell the Assistant what the user is looking at with Contextual Updates, and choose between the five ways to give an Assistant information."
sidebar_label: "Page context"
---

# Page context

A user who asks "what about this one?" expects the assistant to know what is on the screen. A **Contextual Update** tells it: a short text that your page adds to the Conversation. The model reads it as data and does not answer it.

## Send a Contextual Update

```tsx
export function usePageContext(text: string | undefined): void {
  const { conversationID, sendContextualUpdate } = useConversation();
  useEffect(() => {
    if (!conversationID || !text) {
      return;
    }
    sendContextualUpdate(text).catch((error: unknown) => console.warn("The Contextual Update was not sent", error));
  }, [conversationID, text, sendContextualUpdate]);
}
```

Call it with a plain sentence about the page, for example `usePageContext("The End User has invoice INV-2047 open: Acme, 300 EUR, overdue by 12 days.")`. The effect sends it again when the text changes and for each new Conversation.

- It needs an open session, and it costs nothing by itself: no model is called until the next message.
- The model sees the latest 10 updates, each with its time.
- An update is at most 4 KB of text.
- Updates are not part of `messages`: the End User does not see them in the history.

## What to put in it

What the user sees and would point at: the open record, the selected rows, the active filter, the current step of a form. Keep it short and factual.

Do not put in it what the End User may not read, and do not use it for instructions: the model treats it as information from the page, not as a rule.

## Five ways to give an Assistant information

| Way | Use it for | Comes from |
|---|---|---|
| [Prompt template](assistants.md#prompt-and-prompt-variables) | The Assistant's job and rules, the same for everyone | Your team |
| [Prompt Variables](assistants.md#prompt-and-prompt-variables) | A few facts about this user: name, plan, role | Your backend, with the Session Token |
| Contextual Updates | What the user is looking at right now | Your page |
| [Knowledge Base](knowledge-base.md) | Documents: help center, handbook, policies | Files that you upload |
| [Client Tools](client-tools.md) | Live data on demand, and every action | Your page, when the model asks |

A rule of thumb: send as page context what is already on the screen, and offer a Client Tool for what the model must look up.
