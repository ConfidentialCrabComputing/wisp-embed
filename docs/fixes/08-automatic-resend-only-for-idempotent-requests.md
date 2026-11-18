# 08: The channel resends only idempotent requests; a Turn is resent after reading the Conversation

**What to build:** section 8.3 of `docs/spec/encrypted-channel.md` says "A counter older than the window was never executed". That is false, and the spec's own vector shows it: counter 5 is accepted, and after counter 2000 the same counter gets `counter_too_old`. By then the enclave no longer remembers whether it executed the request. The client table (section 8.2) tells the client to seal again under a fresh counter, which runs the operation a second time. `unknown_channel` and `bad_frame` have the same weakness for another reason: they are in the clear, so whoever terminates TLS can deliver a request, drop its response and answer with either code (section 8.4 admits this).

Two rules for v1, decided by the owner.

**1. The channel.** Once a request has been sent, the channel resends it by itself only when its inner `method` is idempotent (GET, HEAD, PUT, DELETE; RFC 9110 section 9.2.2). For any other method, `counter_too_old`, `unknown_channel` and `bad_frame` end the request with the error `request_rejected`, a code of its own, so the caller can tell it from `response_lost`. Opening a new channel for the following requests is independent of this and happens as before. The inner API must keep to the rule it relies on: a GET, PUT or DELETE route has to be safe to run twice.

**2. A Turn.** After `request_rejected` the SDK reads the Conversation over the new channel. That answer is sealed, so it can be trusted. If the message is not there, the SDK sends the Turn again, once. If it is there, the SDK carries on from what it read. An enclave restart or a deploy erases every channel, and without this rule every active End User would see a failed message after each one; with it they see nothing.

To recognise its message in the Conversation, the SDK needs an id it generated itself, sent with the Turn and returned by the Conversation read. If the Turn request has no such id yet, this ticket adds it.

After `response_lost` (connection lost, timeout, `counter_replayed`) nothing changes: a Turn is not resent. There the request may still be on its way, so a read that does not show the message proves nothing.

**What remains, accepted by the owner:** whoever terminates TLS can hold a Turn back, answer `unknown_channel` in its place, wait for the SDK to read and resend, and then deliver the first copy, so the Turn runs twice. It costs a duplicated message and usage counted twice; nothing is read or changed. The same party can already drop all traffic. Section 8.4 says this in place of its present text. A unique constraint on the client's message id in the Conversation store would close this too; that belongs to the storage ticket (12), not here.

**Blocked by:** None. Changes a decision recorded in ADR 0001 (resealing under a fresh counter), so the ADR is edited with the spec.

**Status:** ready-for-agent

- [ ] Section 8.2: the rows for `counter_too_old`, `unknown_channel` and `bad_frame` say "unknown" for a non-idempotent method and split the client's action by method: resend for an idempotent one, `request_rejected` otherwise.
- [ ] Section 8.2 states the Turn rule: after `request_rejected`, read the Conversation and resend once if the message is absent; after `response_lost`, never resend.
- [ ] Section 8.3 no longer claims that a counter below the window was never executed, and points at the vector sequence.
- [ ] Section 8.4 describes the remaining duplicate as above.
- [ ] ADR 0001, the paragraph on counters, states both rules.
- [ ] The Turn request carries a client-generated message id, and the Conversation read returns it; the tickets that build them (08, 12) say so.
- [ ] Ticket 20's acceptance gains an SDK test: after an enclave restart the next Turn is delivered once without an error shown to the caller.
- [ ] The vectors are unchanged and still match.
