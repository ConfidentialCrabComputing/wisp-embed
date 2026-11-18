# 02: Ticket 20 matches the spec: fresh key, quote source outside a TEE, tunnel-only router

**What to build:** three corrections so that ticket `docs/embed-mvp/20-encrypted-channel-implementation.md` can be built from the spec as written.

1. **Key.** Ticket 20 says "the enclave key is derived from the local root key". Spec section 3.2 and ADR 0001 require a fresh P-256 key for every handshake, never derived from the application key. Replace the sentence.
2. **Running outside a TEE.** Ticket 20 comes before attestation (ticket 21), but the handshake of section 3.2 must return a quote. The wire format stays the same; there is no `quote: null` variant, because that would be a second branch in the client and a path for downgrade. Instead the service takes its quote from a replaceable quote source (a fake in tests, the dstack simulator locally, the TEE in production). The spec says in section 3.4 that a client with verification turned off skips check 2 only and still does checks 1, 3 and 4, reading the report data from the quote, and that the switch is accepted only on a page served from localhost (as ticket 21 already requires).
3. **Routes.** Ticket 20's criterion "All content-bearing endpoints refuse plaintext bodies" predates the tunnel and suggests public REST routes, which section 2 forbids. Replace it with: the router is reachable only through the tunnel, and any other public path answers 404.

**Blocked by:** None.

**Status:** ready-for-agent

- [ ] Ticket 20 says the key is generated fresh for every handshake and names the replaceable quote source; "derived from the local root key" is gone.
- [ ] Ticket 20's plaintext criterion is replaced by the tunnel-only criterion.
- [ ] Spec section 3.4 defines what verification-off skips (check 2 only) and where it is allowed (localhost only).
- [ ] The handshake response format in section 3.2 is unchanged.
