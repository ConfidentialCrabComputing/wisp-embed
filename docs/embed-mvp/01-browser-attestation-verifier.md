# 01: Browser build of the attestation verifier

**What to build:** wisp-attestation-schema ships a build of its quote verifier and pins checks that runs in a browser. Today it loads its WASM through `node:fs` and uses `node:crypto`. The browser build uses neither, and fetches its WASM (about 750 KB) only when verification is first requested, so it never loads with the Organization's page. The verifier also refuses a TCB Info past its signed `nextUpdate` (dcap-qvl 0.2.6 does this; test it at the boundary). QE Identity and CRL freshness are out of MVP scope.

**Blocked by:** None (can start immediately).

**Status:** done — wisp-attestation-schema 0.3.0 (PR #6). Superseded by issue #54: since 0.4.0 the verifier is `@phala/dcap-qvl`, pure JavaScript, with no WASM; it is still imported only on the first verification.

- [x] The same recorded quotes the Node tests use verify in a browser test environment with the same results.
- [x] The browser build imports nothing from `node:*`.
- [x] The WASM is fetched lazily, on the first verification call.
- [x] A TCB Info past its signed `nextUpdate` is refused in both the Node and browser builds, with a test.
- [x] The Node build and its current consumers (wisp-agent and others) are unaffected.
