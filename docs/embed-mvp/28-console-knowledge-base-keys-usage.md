# 28: Console: Knowledge Base, API keys and usage screens

**What to build:** the rest of the Console. Per Assistant, a Knowledge Base screen to upload and delete files and see their indexing state. An API keys screen that lists keys with their name, Assistant reach and last-used time, and revokes them. It has no create control and shows no secret: the Organization's backend obtains keys by enrollment and creates the others (issue #49). The screen says so. A usage screen with a table of this month's tokens per Assistant and what remains of the Organization's limit. No charts.

**Blocked by:** 27 (Console: Clerk sign-in and Assistant screens), 23 (Knowledge Base ingestion), 18 (Limits and usage ledger).

**Status:** ready-for-agent

- [ ] A Member uploads a file and watches it go from indexing to indexed, then deletes it.
- [ ] A Member lists keys and revokes one; after that, the key is refused. The screen has no create control and shows no secret.
- [ ] The usage table matches the ledger for the current month and shows the remaining Organization limit.
