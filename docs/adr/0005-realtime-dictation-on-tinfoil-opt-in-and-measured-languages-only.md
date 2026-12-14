# Realtime dictation goes to Tinfoil's Voxtral behind wisp-proxy, opt-in per Assistant and only in measured languages

An Assistant can turn on realtime dictation: the SDK streams the End User's audio through the Embed service and wisp-proxy to Voxtral Mini 4B Realtime on Tinfoil, and the End User sees the text while speaking. Clip dictation (one WebM or MP4 clip sent after the End User stops, to Whisper large v3) stays the default and takes every dictation that realtime does not cover. This amends ADR 0003 on four points: the model, the transport, a per-Assistant realtime setting, and a fallback to clip dictation. The provider stays behind wisp-proxy, and audio follows the same attested path as text.

We chose this on the spike of #157 (PR #161, `evals/dictation/results/verdict-2026-12-14c/verdict.md`). On the six measured languages Voxtral stays within 5 points of Whisper (WER: en 5.1%, ru 4.3%, de 2.8%, fr 11.9%, es 2.0%; CER: ja 16.1%), the final text arrives 574 ms (p95) after the end of the audio, and 569 sockets had no failure. That verdict is provisional: its clips are synthetic, and it asks for a new measurement on consented human recordings before anyone acts on it. We act on it without them, with a live test in French on 2026-12-14 (see Considered Options). The spike also showed why realtime must not take every language: on Polish, Turkish and Vietnamese the model never refuses; it writes fluent or garbled text, sometimes in another script or as an English sentence with another meaning, or nothing, and the transcript gives no reliable signal that the language was wrong.

## Decision

- **Opt-in per Assistant.** An Assistant with dictation on can also turn realtime on. It is off by default. An old SDK keeps clip dictation.
- **Only measured languages, chosen before capture.** The integrating page gives the dictation's language as a BCP 47 tag; the SDK never guesses it. The SDK lowercases the tag and keeps its primary subtag (`fr-FR` and `FR` become `fr`). The SDK starts a realtime dictation only when the Assistant has realtime on and that subtag is one of en, ru, de, fr, es or ja; otherwise it records a clip, as today. The service checks the same rule and refuses a realtime dictation that breaks it, and the SDK then records a clip before any audio is captured. A new realtime language needs a measurement with the spike harness first.
- **Path.** SDK → Embed service, inside the unchanged encrypted channel (#172) → a realtime transcription route in wisp-proxy (wisp-proxy#76) → Tinfoil. The service never calls Tinfoil directly.
- **Trust.** wisp-proxy verifies and pins Tinfoil's router (`tinfoilsh/confidential-model-router`: envelope, provenance, quote and policy) before any audio leaves, and records its digest. The hop from the router to the model enclave belongs to Tinfoil and wisp-proxy does not verify it. The guarantee says so (#174).
- **Limits.** A dictation is at most 120 seconds of audio (`maxClipSeconds`), 3,840,000 bytes of PCM16 mono at 16 kHz. wisp-proxy keeps its own idle and absolute deadlines, because the provider holds a socket open without the final commit.
- **Text.** The End User sees partial text while speaking (#173). The dictation's answer is the final text only, as for a clip.
- **Failure.** During a realtime dictation the SDK also records a WebM or MP4 clip of the same audio, in the browser only. When realtime cannot start, or ends without final text, the SDK sends that clip as a clip dictation; the partial text stays on screen, marked as not final, until the clip's text replaces it. When the clip dictation fails too, the End User gets the clip dictation's error, as today.
- **Billing.** The ledger records the seconds of one dictation once, whichever path gave its final text. Tinfoil prices this model per request ($0.002 on tinfoil.sh/pricing, 2026-12-14), not per second, and does not say what a request is on a socket. wisp-proxy therefore records $0.002 of provider cost for every socket it opens to Tinfoil, whatever its outcome, and a fallback adds the clip's Whisper cost. wisp-proxy#75 checks this against the real charges for a finished socket, an abort before audio, an abort after audio, a deadline and a reconnect, and corrects the rule.

## Considered Options

- **Voxtral as the default in place of Whisper.** Rejected: the preregistration of #157 forbids it, the model writes wrong text on languages it does not cover, and the live French test kept a gap to Whisper.
- **Realtime for every language, detected by the model.** Rejected: an uncovered language gives wrong text with no error.
- **Declared languages per Assistant.** Rejected, as in ADR 0003: an Assistant serves End Users in several languages, and the integrating page knows the End User's language better than a setting does.
- **The service choosing the model after capture.** Rejected: realtime audio is PCM and the clip route accepts only WebM and MP4, so the choice has to come before capture.
- **The browser calling Tinfoil directly.** Rejected: a browser cannot verify the router, and the call would skip wisp-proxy, its metering and the guarantee.
- **Human recordings before any build (#170).** Rejected by decision: the build goes ahead on the spike's synthetic verdict and the live French test. The risk is that real voices, microphones and rooms do worse than the synthetic clips; the opt-in keeps that risk with the Organizations that turn realtime on.

## Consequences

- wisp-proxy gains a realtime route, Tinfoil attestation for transcription, socket deadlines, a per-request provider price and a Node runtime with OpenSSL 3.5 (wisp-proxy#76).
- The Embed service gains resumable dictation routes, the language rule, and limits per End User, per Organization and per provider (#172); the SDK gains audio capture at 16 kHz, the parallel clip, the fallback and `partialText` (#173).
- The guarantee chain table, `docs/organizations/dictation.md` and the release checklist change before release (#174).
- A realtime dictation depends on Tinfoil being up, and on Whisper for its fallback.
