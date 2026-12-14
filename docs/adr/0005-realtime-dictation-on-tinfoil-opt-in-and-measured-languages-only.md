# Realtime dictation runs on Tinfoil's Voxtral behind wisp-proxy, opt-in per Assistant and only in measured languages

An Assistant can turn on realtime dictation: the SDK streams the End User's audio through the Embed service and wisp-proxy to Voxtral Mini 4B Realtime on Tinfoil, and the End User sees the text while speaking. Whisper large v3 in batch stays the default, and it takes every dictation that realtime does not cover. This amends ADR 0003 for the model and the transport only: the provider stays behind wisp-proxy, and audio follows the same attested path as text.

We chose this because the spike of #157 met its preregistered rules: on the six measured languages Voxtral stays within 5 points of Whisper (en 5.1%, ru 4.3%, de 2.8%, fr 11.9%, es 2.0%, ja 16.1% CER), the final text arrives 574 ms (p95) after the end of the audio, and 569 sockets had no failure (`evals/dictation/results/verdict-2026-12-14c`). A live test in French on 2026-12-14 confirmed it in use. The spike also showed why realtime must not take every language: on Polish, Turkish and Vietnamese the model never refuses, it writes fluent text in the wrong script or an English sentence with another meaning, and the transcript gives no signal that the language was wrong.

## Decision

- **Opt-in per Assistant.** An Assistant with dictation on can also turn realtime on. It is off by default. Old SDKs keep batch dictation.
- **Only measured languages.** The SDK sends the language of the dictation, given by the integrating page (a BCP 47 primary subtag); the SDK never guesses it. The service uses realtime only when the Assistant turned it on and the language is one of en, ru, de, fr, es or ja. Any other language, or none, goes to Whisper batch, which detects the language itself. A new realtime language needs a measurement with the spike harness first.
- **Path.** SDK → Embed service, inside the unchanged encrypted channel (#172) → a realtime transcription route in wisp-proxy (wisp-proxy#76) → Tinfoil. The service never calls Tinfoil directly.
- **Trust.** wisp-proxy verifies and pins Tinfoil's router (`tinfoilsh/confidential-model-router`: envelope, provenance, quote and policy) before any audio leaves, and records its digest. The hop from the router to the model enclave belongs to Tinfoil and wisp-proxy does not verify it. The guarantee says so (#174).
- **Limits.** A dictation is at most 120 seconds of audio (`maxClipSeconds`), 3,840,000 bytes of PCM16 mono at 16 kHz. wisp-proxy keeps its own idle and absolute deadlines, because the provider holds a socket open without the final commit.
- **Text.** The End User sees partial text while speaking (#173). The dictation's answer is the final text only, as in batch.
- **Billing.** The ledger records the seconds of a realtime dictation as it does for batch. Tinfoil prices this model per request ($0.002 on tinfoil.sh/pricing, 2026-12-14), not per second, so wisp-proxy records the provider cost as $0.002 per dictation: one dictation is one socket and one request. wisp-proxy#75 checks that unit against the real charges and corrects it.

## Considered Options

- **Voxtral as the default in place of Whisper.** Rejected: the preregistration of #157 forbids it, the model writes garbage on languages it does not cover, and the live French test kept a gap to Whisper.
- **Realtime for every language, detected by the model.** Rejected: an uncovered language gives fluent wrong text with no error.
- **Declared languages per Assistant.** Rejected, as in ADR 0003: an Assistant serves End Users in several languages, and the integrating page knows the End User's language better than a setting does.
- **The browser calling Tinfoil directly.** Rejected: a browser cannot verify the router, and the call would skip wisp-proxy, its metering and the guarantee.
- **Human recordings before any build (#170).** Rejected by decision: the build goes ahead on the spike's synthetic verdict and the live French test. The risk is that real voices, microphones and rooms do worse than the synthetic clips; the opt-in keeps that risk with the Organizations that turn realtime on.

## Consequences

- wisp-proxy gains a realtime route, Tinfoil attestation for transcription, socket deadlines and a Node runtime with OpenSSL 3.5 (wisp-proxy#76).
- The Embed service gains resumable dictation routes and limits per End User, per Organization and per provider (#172); the SDK gains audio capture at 16 kHz and `partialText` (#173).
- The guarantee chain table, `docs/organizations/dictation.md` and the release checklist change before release (#174).
- A realtime dictation depends on Tinfoil being up; when realtime cannot start, the SDK falls back to batch.
