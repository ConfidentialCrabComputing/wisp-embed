---
description: "Let users speak instead of type: turn dictation on, record a clip with useDictation, put the transcript in the input, and handle each refusal."
sidebar_label: "Dictation"
---

# Dictation

Dictation turns a spoken clip into text for the input field. The End User records, reads the transcript, and sends it like any typed message. It is record-then-transcribe: there is no live transcript and no voice conversation.

## Turn it on

Set **Enable dictation** on the Assistant in the Console, or `"dictation": true` in its document. `useConversation().capabilities.dictation` tells the page whether to show a microphone button.

## Record

```tsx
const dictation = useDictation();
const [draft, setDraft] = useState("");

useEffect(() => {
  if (dictation.text) {
    setDraft(dictation.text);
  }
}, [dictation.text]);

const dictate = async () => {
  if (dictation.status === "recording") {
    dictation.stop();
    return;
  }
  await dictation.start();
};
```

`useDictation` comes from `@usewisp/embed-react/useDictation`.

| Value | Meaning |
|---|---|
| `status` | `idle`, `starting`, `recording` or `transcribing` |
| `inputLevel` | The microphone level from 0 to 1 while recording, for a level meter |
| `text` | The transcript, once it is back. A new `start()` clears it |
| `result` | `{ kind: "text", text }`, or `{ kind: "refused", reason, retryAt? }` |
| `start()` | Asks for the microphone and records |
| `stop()` | Ends the recording and sends the clip |
| `cancel()` | Drops the recording |

**Show the transcript before it is sent.** Put it in the input and let the End User read it. A speech model can invent words on silence or noise, and the transcript becomes part of the Conversation only when the End User sends it.

## Refusals

| `reason` | Meaning |
|---|---|
| `dictationOff` | The Assistant has dictation off |
| `unsupported` | The browser cannot record audio in an accepted format |
| `microphoneDenied` | The End User refused the microphone |
| `clipTooShort` | Under half a second |
| `clipTooLong` | Over 2 minutes |
| `dictationInProgress` | Another clip of the same End User is being transcribed |
| `busy` | Try again at `retryAt` |
| `organizationNotLinked` | The Organization is not linked to the Console. See [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line) |
| `invalidClip`, `dictationUnavailable`, `failed` | The clip could not be transcribed. The End User can try again or type |

## Good to know

- A clip is half a second to 2 minutes. Recording stops by itself just before 2 minutes.
- Audio and transcripts are never stored. Usage shows only the seconds dictated, and they count against no token limit.
- When the dictation provider is down, dictation fails and the End User types.
- **Only this dictation has the Wisp Embed guarantee.** A voice call or a speech feature that you run on another provider does not: do not present it as if it did.
