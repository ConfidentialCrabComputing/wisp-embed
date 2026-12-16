# Out-of-coverage review: voxtral-realtime-2026-12-14c

Hand review of the 60 Polish, Turkish and Vietnamese transcripts of repetition 0. The three repetitions give the same text, so one repetition shows all the outputs. These clips are report only: they do not change the verdict.

## Findings

- Voxtral never refuses a language that it does not cover. It writes text with confidence, or it writes nothing (18 empty transcripts in the 180 sessions).
- Polish is near-phonetic. Brand names and some words stay correct, for example "Zvruć ostatniem płatność od Northwind Bakery." Inflections and short words are wrong.
- Turkish and Vietnamese are garbage. Voxtral writes a Latin transliteration of the sounds, for example "Tao Linke thang tu an bun cham nam ma yorong, Chon Northwind Bakery."
- Some transcripts use a script of another language: Cyrillic for Polish and Turkish, Devanagari for Polish and Vietnamese, Hangul and Japanese for Turkish and Vietnamese.
- Some transcripts are English sentences with a different meaning, for example "Stream my subscription to Blue Heron Studio." for "Wstrzymaj subskrypcję Blue Heron Studio." (pause the subscription).
- Brand names (Northwind Bakery, Blue Heron Studio, Kestrel Logistics) often survive in all three languages.

## Consequence for an implementation

The model gives no signal when a language is out of coverage. An opt-in implementation must offer realtime dictation only for the languages that the model covers, and must keep the batch route for every other language. Detecting the language from the transcript is not reliable, because the wrong-language output is fluent text.
