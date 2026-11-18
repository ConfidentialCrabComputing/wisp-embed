# 21: Service attestation and SDK verification

**What to build:** the service exposes its attestation quote, as the proxy does, with the hash of its channel key-agreement key bound into the report data. Before the first Turn, the SDK verifies the quote with the attestation verifier (browser build in the browser, Node build in the server package) against the Embed service's signed pins from pins-worker, checking their signature with the Embed pins public key and `keyId` the SDK embeds (a key separate from the proxy's, see 02), using collateral fetched through pins-worker and never from the Embed service. It verifies again every 15 minutes and on every Session Token renewal, each time with a fresh nonce: the first request made when the channel is 15 minutes old, or after the Session Token was renewed, opens a new channel before it is sent. The SDK has no timer for this, and an idle SDK makes no handshake; no request is ever sealed under a verification older than 15 minutes (spec section 9). If verification fails, the SDK refuses to send. A verification failure mid-Conversation stops sending and sets the status `attestation_failed`. A handshake that does not complete (connection lost, timeout, `5xx`, `busy`, `attestation_unavailable`, `bad_handshake`) is not a verification failure: the request that needed the channel fails with `channel_failed`, the next request tries the handshake again, and nothing is sent on a channel older than 15 minutes meanwhile (spec section 9). Verification can be turned off only on a page served from localhost, for development against a service running outside a TEE.

**Blocked by:** 20 (Encrypted channel implementation), 01 (Browser build of the attestation verifier), 02 (pins-worker: Embed pins and PCCS proxy).

**Status:** ready-for-agent

- [ ] SDK test with recorded quotes: a valid quote opens the channel, and a quote failing pins, pins signed with any key but the Embed pins key (the proxy's included), a mismatched key hash or a stale nonce refuses before any message is sent.
- [ ] A request made when the channel is 15 minutes old, or after a Session Token renewal, opens a new channel first, observable in tests. Without a request no handshake is made.
- [ ] A mid-Conversation verification failure yields `attestation_failed`, and no further request leaves the SDK.
- [ ] A handshake that does not complete at the 15-minute renewal yields `channel_failed` for that request, not `attestation_failed`. No request is sent on the old channel, and the next request opens a channel once the handshake completes.
- [ ] The verification-off switch is rejected on any non-localhost origin.
- [ ] The verifier WASM is not loaded until a channel is first opened.
