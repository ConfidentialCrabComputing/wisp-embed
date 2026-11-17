# 22: The service verifies wisp-proxy's attestation

**What to build:** the Embed service verifies wisp-proxy's quote against the proxy's signed pins when it connects and every 15 minutes after, with the same Node verifier the Runtime uses. When verification fails it stops calling the proxy. Turns then end with `failed`, and the SDK can show a clear "unavailable" status.

**Blocked by:** 08 (Walking skeleton).

**Status:** ready-for-agent

- [ ] With a valid recorded proxy quote, Turns proceed.
- [ ] With a failing quote, no request reaches the proxy, and Turns end with `failed`.
- [ ] Reverification happens every 15 minutes, and recovery after a later valid quote works.
