# 01: Verifier accepts a caller-supplied report data binding

**What to build:** the attestation verifier in wisp-attestation-schema gets a second way to check `report_data[0..32]`. Today it always requires the proxy's binding: 12 zero bytes and `signing_address`, with `session_sig` recovered to that address (`src/verifier.ts`, step 2). An Embed handshake quote carries `SHA-256(LABEL_KEY ‖ enclave_key)` there and has no `signing_address` or `session_sig`, so every Embed quote fails with `SignerMismatch`. In the new mode the caller passes the 32 bytes it expects, and the verifier compares them itself in place of the signer check. The check stays inside the verifier, so a caller cannot forget it. The default mode is the proxy's and does not change.

Ticket `docs/embed-mvp/01-browser-attestation-verifier.md` is already implemented, so this is a separate change on top of it; it covers both the Node and the browser build. The matching sentence in the channel spec is item 7 of `06-spec-wording.md`.

**Repo:** `wisp-attestation-schema`

**Blocked by:** None. Blocks ticket 21, not ticket 20.

**Status:** ready-for-agent

- [ ] With an expected 32-byte value supplied, a quote whose `report_data[0..32]` equals it passes without `signing_address` and `session_sig`, and any other value fails with a reason of its own.
- [ ] Without that value the verifier behaves as today; the existing tests pass unchanged, and wisp-agent is unaffected.
- [ ] The response type allows `signing_address` and `session_sig` to be absent only in the new mode.
- [ ] The new mode works in both the Node and the browser build, with a test in each.
