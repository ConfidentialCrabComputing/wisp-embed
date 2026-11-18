# 07: Test vectors for padding boundaries

**What to build:** the vectors cover one request padded to 256 and three events, none at a boundary. Padding is where an off-by-one is most likely, and the two rules differ (power of two with a floor of 256, multiple of 64). Add to `docs/spec/encrypted-channel-vectors.mjs`, and regenerate the JSON with `--write`:

- A `padding` section: payload length and padded plaintext length, for requests with payloads of 0, 252, 253, 508 and 509 bytes, and for stream events with payloads of 1, 60, 61, 124 and 125 bytes. Lengths only, no ciphertext.
- One rejected plaintext whose `pad_len` is larger than `len(plaintext) - 4`, with the result `bad_frame`.

Add a row for the new section to the table in section 12 of the spec.

**Blocked by:** None.

**Status:** ready-for-agent

- [ ] The script asserts each length through the same padding functions it uses for the frames, and that the oversized `pad_len` is rejected.
- [ ] `node docs/spec/encrypted-channel-vectors.mjs` prints `vectors match` after regeneration.
- [ ] Section 12 lists the `padding` section.
