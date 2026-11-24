# 09: Organizations, API keys and the Assistant configuration API

**What to build:** the service becomes multi-tenant. Wisp's operator creates an Organization with its monthly token limit and the enrollment public key the Organization gives it; sign-up is closed. Creation returns no key and no other secret; the backend gets its first full-access key by signed enrollment (issue #49). An Organization's backend, using an API key, creates, reads, updates and deletes Assistants as plain documents: prompt template with named variables, model, limits, retention, allowed origins, and dictation on or off. Client Tools and the Knowledge Base attach in later tickets. A saved change takes effect from the next Turn, in running Conversations too. There are no versions. Each environment is a separate Assistant, and there is no environment tag. A key is shown once, stored as a hash, has a name and a last-used time, and can be limited to a list of Assistants; by default it reaches all of them. The backend creates and revokes its own keys. Every stored row carries its Organization. The skeleton's preconfigured Assistant is replaced by a real one.

**Blocked by:** 08 (Walking skeleton).

**Status:** ready-for-agent

- [ ] An operator-only path creates an Organization and sets its monthly limit. It returns no key or other secret.
- [ ] A new key's secret is returned once and never again. Only its hash is stored.
- [ ] A key limited to some Assistants is refused for the others (HTTP API test).
- [ ] A revoked key is refused at once.
- [ ] A key of one Organization cannot see or touch another Organization's Assistants.
- [ ] An edited prompt is used by the next Turn of an already running Conversation.
- [ ] Every table carries an Organization id.
