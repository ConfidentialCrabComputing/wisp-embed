# 12: Stored Conversations and End User history

**What to build:** Conversations live in PostgreSQL and can be continued until they are deleted. The SDK generates the Conversation id when it starts a Conversation: a random UUID from the platform's cryptographic generator (`crypto.randomUUID()`). Every Turn carries it, and there is no request that only creates a Conversation. The first Turn of a Conversation says that it creates it, and the service stores the Conversation when it accepts that Turn. The SDK says so on every Turn until it has seen the Conversation stored: a Turn on it was accepted, or a Conversation read returned it. A Turn that does not say so, on a Conversation that is not stored (deleted from another tab, by retention or by the Organization's backend), is refused with a sealed `404` and stores nothing, so a deleted Conversation is never brought back by a late Turn. A Turn that says it creates a Conversation that is already stored runs as an ordinary Turn on it; this is the second copy of a duplicated first Turn (spec section 8.4), nothing new. The id gives no right to anything: the service looks a Conversation up only among those of the same Organization, Assistant and End User (ticket 13 binds these ids into the ciphertext), so the same id under another End User is another Conversation. The service refuses an id that is not a UUID. A Turn's outcome is stored before its terminal event is sent. A browser that lost the stream reads the Conversation again and carries on; there is no stream resume. Only one Turn at a time runs per Conversation, and a concurrent one is refused. The service keeps this in the enclave's memory, not in the database (ticket 32). Under their own Session Token, an End User lists their Conversations on the Assistant (paged, newest first, with titles), reads one, and deletes one, through the SDK. A title is generated from the first exchange. One End User's token can never reach another End User's Conversation. This is enforced by construction: every query is scoped by the token's Organization, Assistant and End User. Content is stored in the clear in this ticket; encryption comes in the next.

**Blocked by:** 11 (Session Tokens, Prompt Variables and allowed origins).

**Status:** ready-for-agent

- [ ] An SDK test starts a Conversation, sends two Turns, lists it with a title, reads it back, continues it, and deletes it.
- [ ] The SDK makes the Conversation id and the first Turn creates the Conversation, with no other request.
- [ ] A Turn that does not create, on a Conversation that is not stored, is answered `404` and stores nothing.
- [ ] A Turn with an id that is not a UUID is refused.
- [ ] The same Conversation id under two End Users is two Conversations.
- [ ] A service restart between Turns loses nothing.
- [ ] A second concurrent Turn on the same Conversation is refused.
- [ ] One End User's token gets not-found for another End User's Conversation on read, continue and delete, and the same holds across Assistants (HTTP API test).
- [ ] History is per Assistant: staging and production never mix.
- [ ] A test proves the outcome is stored before the terminal event is sent.
