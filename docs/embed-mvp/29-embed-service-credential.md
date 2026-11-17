# 29: Embed service credential in wisp-proxy and the service

**What to build:** until this ticket, the Embed service is developed and tested against wisp-proxy with an ordinary end-user JWT, for both chat and transcription, exactly as the proxy works today. This ticket gives the proxy a second way to authenticate beside the end-user JWT: one service credential for the Embed service, held as a static secret in the enclave's environment. Requests made with it are routed, attested and metered like any other, and wisp-billing bills all Embed usage as one account. Neither the proxy nor wisp-billing learns anything about Organizations. The Embed service then switches its chat and transcription calls from the JWT to the credential. Its per-Organization ledger keeps working from the usage the proxy returns.

**Blocked by:** 25 (Dictation end to end).

**Status:** ready-for-agent

- [ ] Chat and transcription requests carrying the service credential are accepted and served. A wrong or missing credential is refused.
- [ ] The end-user JWT path behaves exactly as before.
- [ ] Usage from service-credential requests is metered and billed to one wisp-billing account.
- [ ] Every response under the service credential carries usage (tokens, or seconds for audio), streaming responses included.
- [ ] The Embed service uses the credential for all proxy calls, and its usage ledger and limits tests still pass.
- [ ] The credential never shows up in logs.
- [ ] Proxy side is covered in the proxy's existing test style.
