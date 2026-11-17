# 18: Limits and usage ledger

**What to build:** the service keeps its own usage ledger per Organization, Assistant and End User, built from the usage wisp-proxy returns with every response, and enforces limits from it. The limits are tokens per End User per day and concurrent open Turns per End User (both settings of the Assistant), and tokens per Organization per month (set by Wisp). Hitting any of them refuses the Turn with the terminal event `limit` and a retry time. No Turn outcome ends the Conversation. Wisp's operator can get a monthly report per Organization. The SDK exposes a `limit` outcome that the Organization can turn into a clear message for the End User.

**Blocked by:** 12 (Stored Conversations and End User history).

**Status:** ready-for-agent

- [ ] Each Turn's usage is recorded against Organization, Assistant and End User.
- [ ] HTTP API test: exceeding the daily End User limit refuses with `limit` and a retry time, and the Conversation stays usable afterwards.
- [ ] HTTP API test: exceeding concurrent Turns refuses with `limit`.
- [ ] HTTP API test: exceeding the Organization's monthly limit refuses for all its End Users.
- [ ] One End User at their limit does not affect another.
- [ ] An operator can produce a monthly per-Organization report.
- [ ] Current month usage per Assistant and the remaining Organization limit are readable over the API (for the Console).
