# 06: Wording fixes and derived limits in the channel spec

**What to build:** seven small corrections in `docs/spec/encrypted-channel.md`. None changes the protocol or the vectors.

1. **Section 7:** "Any other line is a `bad_frame`" names an enclave rejection code (400, section 10) for a client-side stream error. The client's code for it is `stream_broken`; say so, and add the case to the list of `stream_broken` causes in the same section.
2. **Section 3.2, step 4:** "erase the private key and the shared secret" cannot be met or tested in JavaScript, where a `CryptoKey` cannot be overwritten. Say: the enclave drops every reference to the private key and overwrites the buffer that held the shared secret.
3. **Section 3.2, step 1:** say `client_key` is exactly 65 bytes starting with `0x04`, next to "`nonce` is exactly 32 bytes". Some WebCrypto implementations import a compressed point, which would be accepted here and fail later as `bad_frame` in place of `bad_handshake`. Same wording for `enclave_key` in section 3.4, check 1.
4. **Section 7, delivery after FIN:** "What it received before the break stays valid" is right for a Turn's event stream and wrong for an ordinary response, whose body may span several frames (a history read with images passes `MAX_EVENT`). Say: a response that is not an event stream is handed to the caller only after its FIN frame; if the stream breaks first, the caller gets `stream_broken` and no body.
5. **Limits as numbers (sections 6 and 7):** state the two limits a receiver enforces while reading, so no one derives them differently. The HTTP body of a tunnel request is at most `MAX_REQUEST + 20` = 33 554 452 bytes. The base64url value of one SSE `data` line is at most 1 398 123 characters (`MAX_EVENT + 16` bytes encoded). Each receiver checks a declared `Content-Length` at once and in any case stops reading past the limit, an unfinished line included. The SSE limit is per frame, not per response.
6. **Section 11, "Events and timing":** "no finer than `COALESCE`" promises too much. `COALESCE` is the window in which body bytes are gathered; the frame that ends a response is sent at once, so the observer sees when each response ended. Describe it so. The algorithm does not change: delaying FIN would slow every answer and would not hide the timing of the exchange.
7. **Section 3.4, check 4:** say the client does this check by passing the expected key hash, `SHA-256(LABEL_KEY ‖ enclave_key)`, to the attestation verifier, which compares it with `report_data[0..32]` itself (`01-verifier-report-data-binding.md`). The client does not compare the bytes on its own.

**Blocked by:** None.

**Status:** ready-for-agent

- [ ] The seven passages read as above.
- [ ] `node docs/spec/encrypted-channel-vectors.mjs` still prints `vectors match`.
