# 29: Console: Knowledge Base, API keys and usage screens

**What to build:** the rest of the Console. Per Assistant, a Knowledge Base screen to upload and delete files and see their indexing state. An API keys screen to create a key (shown once), name it, optionally limit it to some Assistants, see its last-used time, and revoke it. A usage screen with a table of this month's tokens per Assistant and what remains of the Organization's limit. No charts.

**Blocked by:** 28 (Console: Clerk sign-in and Assistant screens), 24 (Knowledge Base ingestion), 19 (Limits and usage ledger).

**Status:** ready-for-agent

- [ ] A Member uploads a file and watches it go from indexing to indexed, then deletes it.
- [ ] A Member creates a key and sees the secret exactly once. After revoking it, the key is refused.
- [ ] The usage table matches the ledger for the current month and shows the remaining Organization limit.
