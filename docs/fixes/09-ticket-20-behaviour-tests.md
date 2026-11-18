# 09: Ticket 20 tests behaviour, not only vectors

**What to build:** the spec says "An implementation conforms when it reproduces every value in that file", and ticket `docs/embed-mvp/20-encrypted-channel-implementation.md` accepts on "pass every test vector". The vectors check bytes. An implementation with a wrong resend rule, a window that forgets, or a client that hands over a truncated body passes all of them. Keep the vectors, say in the spec that they are necessary and not sufficient, and add behaviour checks to ticket 20's acceptance. The checks are tests of the implementation; the vector script does not grow a second implementation of the protocol.

**Blocked by:** 08 (the resend rule the tests check).

**Status:** ready-for-agent

- [ ] The spec's opening paragraph says the vectors are necessary for conformance, and that the behaviour is tested by the implementation.
- [ ] Ticket 20's acceptance lists these tests against the service:
  - the same frame sent twice concurrently is executed once;
  - a frame that does not open leaves the window unchanged (its counter is still accepted afterwards);
  - two handshakes return different enclave keys;
  - a response in flight when its channel passes `LIFETIME` runs to its end.
- [ ] And these against the SDK core:
  - a non-idempotent request answered with `counter_too_old`, `unknown_channel` or `bad_frame` is not resent by the channel and ends as `request_rejected`;
  - a stream that ends before FIN yields `stream_broken`;
  - a response body larger than `MAX_EVENT` is reassembled exactly from several frames, and is not handed to the caller when the last frame is missing;
  - a request sent before a channel rotation finishes on the old channel.
