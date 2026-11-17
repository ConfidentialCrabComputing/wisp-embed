# 26: React SDK

**What to build:** React bindings on the framework-free core, with no UI components. A provider plus three hooks. The conversation hook gives status, messages, the streamed reply, send message (with or without images), send Contextual Update, history (list, open, continue, delete) and capabilities. The client tool hook registers a handler by name with its abort signal. The dictation hook gives recording state, input level and final text. Names and shapes follow the ElevenLabs React SDK wherever the concept is the same, so an Organization can put both providers behind one interface. Statuses include `limit`, unavailable and `attestation_failed`, so the Organization can show clear messages. The core stays usable without React.

**Blocked by:** 15 (Dropped, timed-out and interrupted calls), 25 (Dictation end to end).

**Status:** ready-for-agent

- [ ] A test React app drives a full flow through the hooks: send a message, a Client Tool round trip, a cancel by new message, reopen a Conversation from history and rebuild a card from a stored tool result, and dictation.
- [ ] Hook names and return shapes are documented against their ElevenLabs counterparts, and the differences are listed.
- [ ] The core package has no React dependency.
