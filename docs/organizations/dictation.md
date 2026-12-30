---
description: "Let End Users speak instead of type: turn dictation on, record a clip or follow the text live with useDictation, and handle each refusal."
sidebar_label: "Dictation"
---

# Dictation

Dictation turns speech into text for the input field. The End User speaks, reads the text, and sends it like any typed message. By default it is record-then-transcribe: the End User records a clip and gets its transcript. With realtime dictation on, the text shows while the End User speaks. There is no voice conversation.

## Turn it on

Set **Enable dictation** on the Assistant in the Console, or `"dictation": true` in its document. `useConversation().capabilities.dictation` tells the page whether to show a microphone button.

For realtime dictation, also set **Realtime dictation** in the Console, or `"realtimeDictation": true` in the document. It needs dictation on. Then `capabilities.realtimeDictation` is `true` and `capabilities.realtimeLanguages` lists the measured languages: `en`, `ru`, `de`, `fr`, `es` and `ja`. Realtime audio goes to another provider than clips, by another path: read [Dictation in the guarantee](guarantee.md#dictation) before you turn it on.

To cap the seconds of dictation of the whole Assistant, set `limits.dictationSecondsPerDay`, from 1 to 86,400, or **Dictation seconds per day** in the Console. It is optional on an Assistant with a backend, and required for dictation on an Assistant without one. Then `capabilities.maxDictationSecondsPerDay` gives its value. See [Daily allowance](#daily-allowance).

## Record a clip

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

This snippet replaces the draft with the transcript. To add the transcript to typed text and cut it to the room of the message, use the composer of [Follow the text live](#follow-the-text-live).

| Value | Meaning |
|---|---|
| `status` | `idle`, `starting`, `recording` or `transcribing` |
| `inputLevel` | The microphone level from 0 to 1 while recording, for a level meter |
| `text` | The transcript, once it is back. A new `start()` clears it |
| `partialText` | The text so far of a realtime dictation, while it runs. `undefined` for a clip |
| `capturing` | `true` while the microphone records, for a clip too |
| `confirmed` | `false` when the text of a realtime dictation can miss words: cut at the room, kept after a failure, or made while the browser missed part of the audio (`captureIncomplete`). `true` otherwise |
| `result` | `{ kind: "text", text, confirmed, reason?, retryAt? }`, or `{ kind: "refused", reason, retryAt? }` |
| `start()` | Asks for the microphone and records a clip |
| `start({ language, roomBytes })` | Asks for a realtime dictation, or records a clip when realtime is not possible |
| `stop()` | Ends the recording and sends the clip, or ends the realtime dictation |
| `cancel()` | Drops the recording |

**Show the transcript before it is sent.** Put it in the input and let the End User read it. A speech model can invent words on silence or noise, and the transcript becomes part of the Conversation only when the End User sends it.

## Follow the text live

`start({ language, roomBytes })` starts a realtime dictation when all of these are true: the Assistant has realtime dictation on, the browser can capture raw audio, `language` is a measured language (`fr-CA` counts as `fr`), and `roomBytes` is at least 2,048. Otherwise it records a clip, with no error. A browser that cannot record a clip refuses with `unsupported`, even when it can capture raw audio. `roomBytes` is the room left in the message in UTF-8 bytes, at most 16,384. A clip transcript does not respect `roomBytes`: cut it to the room at a word boundary, or between characters when not even the first word fits, as `fitText` does below.

The component imports `useLayoutEffect`, `useRef` and `useState` from `react`, `FormEvent` from `react` as a type, `useDictation` from `@usewisp/embed-react/useDictation`, `useConversation` from `@usewisp/embed-react/useConversation`, and `maxMessageBytes` from `@usewisp/embed-protocol/turn`. The separator space follows the script of `language`: none for Chinese, Japanese, Thai, Lao, Khmer, Burmese or Tibetan. `fitText` needs `Intl.Segmenter`, which every major browser has since April 2024 (Firefox 125). Mount one composer per `ConversationProvider`: the dictation is shared, so a second composer appends the same text. `send` shows its own errors, never rejects, and resolves to `true` only when the service took the message. A message refused by a limit (`status: "limit"`) stays in the input.

```tsx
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
```

The page has three duties:

- **Give the language the End User speaks.** The language only chooses between realtime and clip dictation; the model does not receive it. Speech in another language can give wrong text.
- **Keep the input read-only** while `status` is not `idle`. The text of a realtime dictation replaces itself as the model hears more.
- **Keep Send off while the text is not confirmed**, until the End User edits it or confirms it. `confirmed` stays `false` on the result: the page keeps its own state, as above.

The composer shows the `reason` of a refusal or of a failure as it is. Give the End User a message for each `reason` instead: see the table below and [Refusals](#refusals).

A realtime dictation has no fixed time limit. It ends when the End User stops it, about 35 seconds after the last new text, or when its text nears `roomBytes`. When the final text does not fit, it is cut at a word boundary and `confirmed` is `false`. Recording stops in these cases as if the page had called `stop()`.

When the service has no room for another realtime dictation, when its provider is down, or when the End User starts too many, the SDK records a clip instead. A start refused because the [daily allowance](#daily-allowance) is spent does not become a clip: the recording ends, and `result` is `{ kind: "refused", reason: "dictationBudgetExhausted", retryAt }`. Once the service has accepted a realtime dictation, it does not change to a clip: when it fails, `result` holds the text received so far, with `confirmed: false` and a `reason`, and the End User dictates the rest again.

| `reason` on a text result | Meaning |
|---|---|
| `providerFailed`, `proxyDistrusted`, `heldAudioFull`, `forwardingStalled`, `ledgerFailed`, `shuttingDown`, `assistantChanged` | The service or the provider stopped the dictation |
| `channelFailed`, `chunkRefused`, `audioWaited`, `noAudio`, `noChunk`, `gapNotFilled`, `noStop` | The audio or the stop did not reach the service in time |
| `invalidChunk`, `chunkTooFarAhead`, `invalidStop`, `protocolError` | The browser and the service did not agree on the audio or the events |
| `dictationEnded`, `dictationExpired`, `noCommit`, `noFinal` | The service ended the dictation, or did not send its final text in time |
| `captureIncomplete` | The browser missed part of the audio. The text is the final text |
| Any other value | The dictation ended before its final text |

### Capacity

Live realtime dictations and their kept texts get a quarter of the service's memory: the memory limit of its container when one is set, else the memory of the machine. One Organization gets at most an eighth of that quarter. Each counts 1.7 MB at the largest room. These are ceilings, not measured concurrency: other limits of the service can bind first.

| Memory | Live realtime dictations | Of one Organization |
|---|---|---|
| 4 GiB | 631 | 78 |
| 8 GiB | 1,263 | 157 |
| 16 GiB | 2,526 | 315 |

An End User can start 6 realtime dictations in a row, then one every 10 seconds; an Organization 120 in a row, then 2 a second; all Organizations together 600 in a row, then 10 a second. On an Assistant without a backend, every Browser Key is a new End User, so the Assistant also has a limit of its own, checked first: all its visitors together can start 12 realtime dictations in a row, then one every 5 seconds. Its starts read the daily allowance before they count against the Organization's limit, so a busy public Assistant, or one whose allowance is spent, takes at most its own limit from the Organization's starts. Several public Assistants together can still use up the Organization's or the service's starts. A start beyond these limits or beyond the ceilings becomes a clip.

The clips of an Assistant without a backend have limits of their own, apart from its realtime starts: the service transcribes at most 4 clips of all its visitors at the same time, and they can send 30 clips in a row, then one a second. A clip beyond either limit gets 503 `busy` with `Retry-After` before its audio is read, and counts nothing. The SDK does not send it again: `result` is `{ kind: "refused", reason: "busy", retryAt }`, and the End User records the clip again or types.

## Daily allowance

With `limits.dictationSecondsPerDay`, the clips and the realtime dictations of the Assistant share that many whole seconds each UTC day, for every End User and every Browser Key together.

- **A clip** longer than the whole allowance gets 409 `dictationExceedsAssistantBudget`. A clip longer than what is left today gets 429 `dictationBudgetExhausted`, with `retryAt`, the next UTC midnight, before it goes to the provider. A clip refused with `busy` or `invalidClip` counts nothing. A clip holds the duration its timestamps give, which is the browser's word. When the service cannot know whether the provider transcribed the clip, for example when the answer is lost, the hold stays; on an Assistant without a backend it grows to one second for every 750 bytes of the clip, at most what is left of the allowance on the day of the hold. A provider outage can then use up the allowance until UTC midnight.
- **A realtime start** finds a spent allowance with the same 429. The dictation ends with that refusal and no clip.
- **A live realtime dictation** takes whole seconds of the allowance before it sends them to the provider. When the allowance grants less than the next audio, the service sends the granted audio, drops the rest, sends a `limit` event and ends the dictation by itself. The text `result` then carries `retryAt`, the next UTC midnight, and its `confirmed` is `false`. When no audio was sent, the text is empty.
- A realtime dictation keeps the allowance it was accepted with, also across a reconnection. A change of `dictationSecondsPerDay` applies to the next dictations, so a live dictation can pass an allowance that you lowered after its start. The seconds left stay shared by every visitor, clip and realtime dictation of the Assistant.
- Each hold counts on the UTC day it was taken. Audio held just before midnight and spoken just after it counts once, on the day before.
- The allowance has no share per End User. One Browser Key can take the whole day, and dictation is then refused for every visitor until UTC midnight. Text still works.
- Suspending the public access of an Assistant without a backend, or turning dictation off, ends the live realtime dictations at once. Their `result` has the `reason` `assistantChanged`. A new dictation of a suspended Assistant gets `failed`.
- No route gives the seconds left today. The usage report gives the billed `dictatedSeconds`: see [Monitor the caps](usage-and-limits.md#monitor-the-caps).

## Refusals

| `reason` | Meaning |
|---|---|
| `dictationOff` | The Assistant has dictation off |
| `unsupported` | The browser cannot record audio in an accepted format |
| `microphoneDenied` | The End User refused the microphone |
| `clipTooShort` | Under half a second |
| `clipTooLong` | Over 2 minutes |
| `dictationInProgress` | Another dictation of the same End User, clip or realtime, is running |
| `busy` | Try again at `retryAt` |
| `organizationNotLinked` | The Organization is not linked to the Console. See [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line) |
| `organizationUnavailable` | The service could not check the Organization's Console link. Try again in a moment |
| `dictationBudgetExhausted` | The Assistant's daily allowance is spent. Dictate again after `retryAt`, the next UTC midnight, or type |
| `dictationExceedsAssistantBudget` | The clip is longer than the Assistant's whole daily allowance. Record a shorter clip, or type |
| `invalidClip`, `dictationUnavailable`, `failed` | The clip could not be transcribed. The End User can try again or type. `failed` is also a refusal that the SDK does not know, such as `publicAccessOff`, or the two allowance refusals in an SDK older than 0.5.0 |

## Good to know

- A clip is half a second to 2 minutes. Recording stops by itself just before 2 minutes.
- Audio and transcripts are never stored. Usage shows only the seconds dictated, and they count against no token limit. They count against `dictationSecondsPerDay` when you set it. A realtime dictation shows under its own model, with one record for each clock hour in which the service reserved its audio. A record can show 0 seconds.
- When the clip dictation provider is down, a clip fails and the End User types.
- **Only this dictation has the Wisp Embed guarantee.** A voice call or a speech feature that you run on another provider does not: do not present it as if it did.
