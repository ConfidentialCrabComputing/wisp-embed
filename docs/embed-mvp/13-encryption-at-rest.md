# 13: Encryption at rest

**What to build:** all content is encrypted inside the service before it is written, so the database operator sees only ciphertext. Keys are derived from the root key: one per End User for their Conversations (messages, tool calls and results, images, title), and one per Organization for its prompts, Client Tool definitions and Knowledge Bases. There is no key table. The Organization, Assistant, End User and Conversation ids are bound into each ciphertext as associated data, so a row moved to another owner does not decrypt. The End User id is stored only as a keyed hash. In the clear remain only Organization and Assistant ids, the keyed hash, timestamps and message counts. The AES-GCM helper is copied from wisp-agent.

**Blocked by:** 12 (Stored Conversations and End User history).

**Status:** ready-for-agent

- [ ] Storage property suite: everything written to content columns is ciphertext, and no plaintext marker is found anywhere in the database.
- [ ] Storage property suite: a row moved to another End User or Organization fails to decrypt and is refused.
- [ ] Storage property suite: a tampered row is refused.
- [ ] The raw End User id appears nowhere in the database.
- [ ] Assistant prompts and configuration are encrypted under the Organization's key.
- [ ] Derived keys may be cached, and are rebuilt from the root key after a restart.
