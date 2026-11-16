# 01: wisp-proxy: Embed service credential

**What to build:** wisp-proxy accepts a second kind of authentication beside the end-user JWT: a single static service credential held in the Embed enclave's environment. Requests made with it are routed, attested and metered like any other, and wisp-billing bills all Embed usage as one account. Neither the proxy nor wisp-billing learns anything about Organizations. Every response returns the usage that the Embed service needs for its own per-Organization ledger.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] A chat request carrying the service credential is accepted and served. A wrong or missing credential is refused.
- [ ] The end-user JWT path behaves exactly as before.
- [ ] Usage from service-credential requests is metered and billed to one wisp-billing account.
- [ ] Every response under the service credential carries token usage, streaming responses included.
- [ ] The credential never shows up in logs.
- [ ] Covered in the proxy's existing test style.
