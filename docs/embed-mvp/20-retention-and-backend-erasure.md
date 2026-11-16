# 20: Retention and backend erasure

**What to build:** each Assistant sets a retention period, 15 minutes at minimum and never zero. A Conversation is deleted, ended or not, once that period has passed since its last message. An End User's delete through the SDK takes effect at once, which lets an Organization that wants nothing kept delete on panel close. With an API key, the Organization's backend lists a named End User's Conversations on an Assistant as metadata only (ids, dates, message counts, never content or titles) and deletes them, to honour an erasure request. The API offers no path by which an Organization obtains Conversation content.

**Blocked by:** 14 (Encryption at rest).

**Status:** ready-for-agent

- [ ] A retention below 15 minutes is refused.
- [ ] HTTP API test: a Conversation idle past retention is gone. One with recent activity is kept.
- [ ] HTTP API test: the backend listing returns ids, dates and counts only, with no content and no title.
- [ ] HTTP API test: backend delete removes the Conversation at once, and the End User no longer sees it.
- [ ] An API key cannot read any Conversation's content through any endpoint.
- [ ] Retention deletion runs without any request having to arrive.
