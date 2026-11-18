# 05: A transport failure of the handshake is not `attestation_failed`

**What to build:** section 9 of `docs/spec/encrypted-channel.md` says "If the handshake or its verification fails, the client stops sending (`attestation_failed`)". The channel is renewed every `REFRESH` (900 s), so one network failure at that moment stops the Assistant for good. Split the two cases:

- **Verification failed** (any check of section 3.4): `attestation_failed`, the client stops sending. As today.
- **The handshake did not complete** (connection lost, timeout, `5xx`, `busy`, `attestation_unavailable`, `bad_handshake`): the request that needed the channel is reported as `channel_failed`, and the next request tries the handshake again, after `Retry-After` when one was given. There is no background retry loop.

Nothing is sealed without a verified channel in either case, so the client still fails closed.

**Decided by the owner:** the client does not keep using the old channel while a new handshake cannot complete. Once the channel is `REFRESH` old, no new request is sent on it. This keeps "verifies every 15 minutes" (PRD, ticket 21) literally true. The rejected alternative, using the old channel until the enclave answers `unknown_channel`, would stretch the interval to 30 minutes.

**Blocked by:** None.

**Status:** ready-for-agent

- [ ] Section 9 separates verification failure from an incomplete handshake, with the client's action for each.
- [ ] Section 9 states whether the old channel is used past `REFRESH`.
- [ ] Ticket 21's wording on `attestation_failed` agrees.
