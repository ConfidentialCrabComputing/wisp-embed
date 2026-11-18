# 02: pins-worker: Embed pins file and cross-origin PCCS proxy

**What to build:** pins-worker serves what a browser needs to verify the Embed enclave without ever asking the Embed service. First, a signed pins file for the Embed service, separate from the proxy's and with its own application id, which the Embed service's CI publishes the same way the proxy's CI does. Second, a caching proxy for Intel's PCCS collateral. Both allow cross-origin reads, so the SDK can fetch them from any Organization's page.

The Embed pins use the same envelope as the proxy's, signed with a separate Ed25519 key and `keyId`, so a compromised proxy publisher cannot sign for the Embed service. When two sets are active, their order in the file says which is the newer: the one written later. A deploy that follows one that did not finish needs this (ticket 30). The worker stores and serves the bytes verbatim and never verifies the signature. The PCCS upstream is Phala's PCCS, set in configuration. A cached response lives at most 900 seconds and never past the collateral's declared `nextUpdate`. This ticket builds the publish endpoint and documents and tests the CI publish contract. The live capture, sign and publish workflow belongs to 30.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] A separate Embed pins file can be published (CI-authenticated) and read publicly. It uses the proxy pins' envelope, signed with its own key, and its CI publish contract is documented, including that of two active sets the one written later in the file is the newer.
- [ ] PCCS collateral requests are proxied to the configured Phala PCCS and cached for at most 900 seconds, never past the collateral's `nextUpdate`.
- [ ] Both answer cross-origin requests from any origin, preflight included.
- [ ] The PCCS proxy forwards the issuer-chain headers (`TCB-Info-Issuer-Chain`, `SGX-TCB-Info-Issuer-Chain`, `SGX-Enclave-Identity-Issuer-Chain`) and lists them in `Access-Control-Expose-Headers`. The browser verifier reads them from the response, and without that header a cross-origin page sees them as null.
- [ ] Publishing the proxy's pins is unaffected.
