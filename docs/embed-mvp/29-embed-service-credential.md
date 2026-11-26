# 29: Embed service credential in wisp-proxy and the service

**What to build:** until this ticket, the Embed service is developed and tested against wisp-proxy with an ordinary end-user JWT, for both chat and transcription, exactly as the proxy works today. This ticket gives the proxy a second way to authenticate beside the end-user JWT: one service credential for the Embed service, held as a static secret in the enclave's environment. With each request the Embed service names the Organization the request is for, as its Clerk organization id (`org_…`) in the `X-Wisp-Org` header, and the proxy puts it on the service principal as `org`. Requests made with the credential are routed and attested like any other, and are not metered or billed yet: the proxy opens no billing ticket for the service principal. Ticket 33 bills them to the named Organization once wisp-billing has Organization accounts. Until then the only bound on spending is the Embed service's own ledger, so its per-Organization monthly limit stays. The Embed service switches its chat and transcription calls from the JWT to the credential. Its ledger keeps working from the usage the proxy returns today.

The header is optional in this ticket, since an Organization may have no Clerk organization yet; ticket 33 makes it required.

**Blocked by:** 25 (Dictation end to end).

**Status:** ready-for-agent

- [ ] Chat, catalogue and transcription requests carrying the service credential are accepted and served. A wrong or missing credential is refused.
- [ ] The service credential reaches no other route: not `/mcp`, not `/auth/me`.
- [ ] The end-user JWT path behaves exactly as before, billing included.
- [ ] A service-credential request with `X-Wisp-Org: org_…` carries that id as the principal's `org`; a malformed value is refused. The header is ignored on JWT requests.
- [ ] Service-credential requests open no billing ticket and send nothing to wisp-billing.
- [ ] Neither the credential nor `X-Wisp-Org` reaches a provider, and the credential never shows up in logs.
- [ ] Responses under the service credential carry the usage they carry today (tokens, or seconds for audio), streaming responses included.
- [ ] The Embed service uses the credential for all proxy calls and sends the Clerk organization id of the Organization when it has one. Its usage ledger and limits tests still pass.
- [ ] Proxy side is covered in the proxy's existing test style.
