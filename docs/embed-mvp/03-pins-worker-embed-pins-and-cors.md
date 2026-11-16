# 03: pins-worker: Embed pins file and cross-origin PCCS proxy

**What to build:** pins-worker serves what a browser needs to verify the Embed enclave without ever asking the Embed service. First, a signed pins file for the Embed service, separate from the proxy's and with its own application id, which the Embed service's CI publishes the same way the proxy's CI does. Second, a caching proxy for Intel's PCCS collateral. Both allow cross-origin reads, so the SDK can fetch them from any Organization's page.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] A separate Embed pins file can be published (CI-authenticated) and read publicly. It is signed in the same way as the proxy's pins.
- [ ] PCCS collateral requests are proxied and cached.
- [ ] Both answer cross-origin requests from any origin, preflight included.
- [ ] Publishing the proxy's pins is unaffected.
