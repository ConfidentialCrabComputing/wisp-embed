# 02: Browser build of the attestation verifier

**What to build:** wisp-attestation-schema ships a build of its quote verifier and pins checks that runs in a browser. Today it loads its WASM through `node:fs` and uses `node:crypto`. The browser build uses neither, and fetches its WASM (about 750 KB) only when verification is first requested, so it never loads with the Organization's page. The verifier also refuses Intel collateral that is past its next-update time. If dcap-qvl 0.2.6 already does this, confirm and test it; if not, add it.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] The same recorded quotes the Node tests use verify in a browser test environment with the same results.
- [ ] The browser build imports nothing from `node:*`.
- [ ] The WASM is fetched lazily, on the first verification call.
- [ ] Collateral past its next-update time is refused in both the Node and browser builds, with a test.
- [ ] The Node build and its current consumers (wisp-agent and others) are unaffected.
