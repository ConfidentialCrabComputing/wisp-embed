# 12: Stored Conversations and End User history

**What to build:** Conversations live in PostgreSQL and can be continued until they are deleted. A Turn's outcome is stored before its terminal event is sent. A browser that lost the stream reads the Conversation again and carries on; there is no stream resume. A message is stored with the message id the SDK sent with its Turn, and the Conversation read returns it, so the SDK can tell whether a Turn it sent has arrived. Only one Turn at a time runs per Conversation, and a concurrent one is refused. Under their own Session Token, an End User lists their Conversations on the Assistant (paged, newest first, with titles), reads one, and deletes one, through the SDK. A title is generated from the first exchange. One End User's token can never reach another End User's Conversation. This is enforced by construction: every query is scoped by the token's Organization, Assistant and End User. Content is stored in the clear in this ticket; encryption comes in the next.

**Blocked by:** 11 (Session Tokens, Prompt Variables and allowed origins).

**Status:** ready-for-agent

- [ ] An SDK test starts a Conversation, sends two Turns, lists it with a title, reads it back, continues it, and deletes it.
- [ ] A service restart between Turns loses nothing.
- [ ] A second concurrent Turn on the same Conversation is refused.
- [ ] One End User's token gets not-found for another End User's Conversation on read, continue and delete, and the same holds across Assistants (HTTP API test).
- [ ] History is per Assistant: staging and production never mix.
- [ ] A test proves the outcome is stored before the terminal event is sent.
- [ ] The Conversation read returns, with each message a Turn brought, the message id the SDK generated for it.
