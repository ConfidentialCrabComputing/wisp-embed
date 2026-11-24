# 02: pins-worker: Embed pins file and cross-origin PCCS proxy

**What to build:** pins-worker serves what a browser needs to verify the Embed enclave without ever asking the Embed service. First, a signed pins file for the Embed service, separate from the proxy's and with its own application id, which the Embed service's CI publishes the same way the proxy's CI does. Second, a caching proxy for Intel's PCCS collateral. Both allow cross-origin reads, so the SDK can fetch them from any Organization's page.

The Embed pins use the same envelope as the proxy's, signed with a separate Ed25519 key and `keyId`, so a compromised proxy publisher cannot sign for the Embed service. The worker stores and serves the bytes verbatim and never verifies the signature. The signed pins file carries a version, a number inside what is signed: the field the proxy's pins already have for it, if they have one, and a field of its own otherwise. pins-worker reads it and refuses to publish a file whose version is not higher than that of the file it holds. The client keeps no pins and so no floor for the version: this refusal is the only thing that stops an older signed file from being published again. The PCCS upstream is Phala's PCCS, set in configuration. A cached response lives at most 900 seconds and never past the collateral's declared `nextUpdate`. This ticket builds the publish endpoint and documents and tests the CI publish contract. The live capture, sign and publish workflow belongs to 30.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] A separate Embed pins file can be published (CI-authenticated) and read publicly. It uses the proxy pins' envelope, signed with its own key, and its CI publish contract is documented.
- [ ] Publishing an Embed pins file whose version is not higher than that of the file pins-worker holds is refused, and the file it holds stays.
- [ ] PCCS collateral requests are proxied to the configured Phala PCCS and cached for at most 900 seconds, never past the collateral's `nextUpdate`.
- [ ] Since issue #54 the proxy also serves the PCK CRL (`/sgx/certification/v4/pckcrl?ca=processor|platform`, as DER) and the root CA CRL (`/sgx/certification/v4/rootcacrl`), which `@phala/dcap-qvl` requests, and caches each CRL no longer than its own `nextUpdate`.
- [ ] Both answer cross-origin requests from any origin, preflight included.
- [ ] The PCCS proxy forwards the issuer-chain headers (`TCB-Info-Issuer-Chain`, `SGX-TCB-Info-Issuer-Chain`, `SGX-Enclave-Identity-Issuer-Chain`, `SGX-PCK-CRL-Issuer-Chain`) and lists them in `Access-Control-Expose-Headers`. The browser verifier reads them from the response, and without that header a cross-origin page sees them as null.
- [ ] Publishing the proxy's pins is unaffected.
