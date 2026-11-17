# 21: Service attestation and SDK verification

**What to build:** the service exposes its attestation quote, as the proxy does, with the hash of its channel key-agreement key bound into the report data. Before the first Turn, the SDK verifies the quote with the attestation verifier (browser build in the browser, Node build in the server package) against the Embed service's signed pins from pins-worker, checking their signature with the Embed pins public key and `keyId` the SDK embeds (a key separate from the proxy's, see 02), using collateral fetched through pins-worker and never from the Embed service. It verifies again every 15 minutes and on every Session Token renewal, each time with a fresh nonce. If verification fails, the SDK refuses to send. A failure mid-Conversation stops sending and sets the status `attestation_failed`. Verification can be turned off only on a page served from localhost, for development against a service running outside a TEE.

**Blocked by:** 20 (Encrypted channel implementation), 01 (Browser build of the attestation verifier), 02 (pins-worker: Embed pins and PCCS proxy).

**Status:** ready-for-agent

- [ ] SDK test with recorded quotes: a valid quote opens the channel, and a quote failing pins, pins signed with any key but the Embed pins key (the proxy's included), a mismatched key hash or a stale nonce refuses before any message is sent.
- [ ] Reverification on the 15-minute timer and on token renewal is observable in tests.
- [ ] A mid-Conversation failure yields `attestation_failed`, and no further request leaves the SDK.
- [ ] The verification-off switch is rejected on any non-localhost origin.
- [ ] The verifier WASM is not loaded until a channel is first opened.
