# Dictation runs on a TEE transcription provider behind wisp-proxy, not in the Embed enclave

Speech to text is sent through wisp-proxy to a transcription model served in a TEE (Whisper large v3 on RedPill by default), not run on the enclave's CPU. The Runtime transcribes voice messages locally with Parakeet TDT 0.6B v3, so a reader will expect the same here. We chose otherwise because the local model covers only 25 European languages and invents text on any other without an error, its CPU latency was unmeasured and would need an in-service queue, and audio can be given the same guarantee as text by sending it along the same attested path as chat requests.

## Considered Options

- **Parakeet on the enclave's CPU** (the Runtime's model). Rejected: limited languages, a declared-languages setting per Assistant to work around it, CPU sizing and a queue in the service.
- **The Embed service calling a TEE provider directly.** Rejected: a second provider credential, a second place for provider attestation and a second meter, against the rule that every model call goes through wisp-proxy.

## Consequences

- Audio leaves the Embed enclave. The guarantee for dictation names the hosting provider's gateway, wisp-proxy and the dictation provider, as it does for text.
- wisp-proxy gains a transcription route, provider attestation for it (on RedPill, a per-response receipt) and per-second metering.
- An Assistant only turns dictation on or off. The model is one setting of the service, chosen by the dictation evaluation.
- Dictation depends on the provider being up; there is no fallback provider in v1.

Amended by ADR 0005: an Assistant can also turn on realtime dictation, which streams audio through wisp-proxy to Voxtral Mini 4B Realtime on Tinfoil, for a language the integrating page gives and only a measured one, with no time limit. On that path wisp-proxy attests Tinfoil's router only, not the model enclave, which is less than clip dictation, whose provider TEE wisp-proxy checks on every response, and more than the model providers of Conversations, which wisp-proxy does not verify, and the provider cost is metered per socket, not per second. A realtime start that Tinfoil does not accept goes on as a clip dictation; after acceptance there is no fallback provider.
