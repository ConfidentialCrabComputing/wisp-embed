# 03: Client handling of `busy` and `too_large`

**What to build:** the client table in section 8.2 of `docs/spec/encrypted-channel.md` has no row for `busy` (429) or `too_large` (413), and the spec does not say whether a request rejected with them was executed. Add one rule in place of a full ordering of the enclave's checks, and two rows.

- **Rule (section 8.1):** the enclave decides every channel error except `counter_replayed` before it records the counter, so a request it rejects this way was not executed.
- **`busy`:** the client does not resend by itself. It reports `busy` to the caller together with the time from `Retry-After`, so the interface can say when to try again. There is no hidden wait and no timer in the SDK. On the handshake route `busy` follows fix 05.
- **`too_large`:** the client does not resend and reports `too_large` to the caller.

Channel errors are unauthenticated, so the rule describes an honest enclave. What the client may resend automatically is settled by fix 08, and `busy` adds no exception to it.

**Blocked by:** None. Fix 04 makes `Retry-After` readable in a browser.

**Status:** ready-for-agent

- [ ] Section 8.1 states the rule.
- [ ] Section 8.2 has rows for `busy` and `too_large` as above.
