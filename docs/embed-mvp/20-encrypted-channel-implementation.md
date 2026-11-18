# 20: Encrypted channel in the service and the SDK core

**What to build:** the channel from the specification, built into the service and into the framework-free SDK core, so it works the same in a browser and in Node (the server package). The browser and the Organization's backend send every request body, and receive every stream event, through it. That includes Turns, history, Contextual Updates, token minting (it carries Prompt Variables), Assistant configuration and Knowledge Base documents. The frontend developer writes no code for it. The enclave key is generated fresh for every handshake, as section 3.2 of the specification requires, and is never derived from the application key. This ticket comes before attestation (21) and the service still runs outside a TEE, so the service takes its quote from a replaceable quote source: a fake in tests, the dstack simulator locally, the TEE in production. The handshake response has the same format with all three; there is no variant without a quote. Until 21 the SDK runs with verification off (spec section 3.4) and reads the report data out of the quote itself, so the fake returns a quote in the TDX layout with the report data of section 3.3 in place.

**Blocked by:** 03 (Encrypted channel specification), 08 (Walking skeleton).

**Status:** ready-for-agent

- [ ] Both implementations pass every test vector in the specification.
- [ ] The router is reachable only through the tunnel: any public path other than the two routes of the specification answers 404.
- [ ] A recorded session replayed to the service is refused.
- [ ] An observer of the HTTP traffic in a test sees no message content, prompt or Prompt Variable.
- [ ] Works in a browser test environment and in Node.
- [ ] The fake quote source returns a TDX-layout quote carrying the report data of section 3.3, and with verification off the SDK refuses a handshake whose quote carries another nonce or key hash.
- [ ] A cross-origin request answered with `busy` lets the SDK read the code and `Retry-After`.
- [ ] A `busy` with `Retry-After: 3600` reaches the caller with a retry time 60 s after the answer arrived. With the date form, a fraction, a sign or no header, it reaches the caller with no retry time (section 10).
- [ ] The vectors check bytes, not behaviour. These tests run against the service:
  - the same frame sent twice concurrently is executed once (section 8.1);
  - a frame that does not open leaves the window unchanged: its counter is still accepted afterwards (section 8.1);
  - two handshakes return different enclave keys (section 3.2);
  - the response headers are sent as soon as the request is accepted, and while a response is open and nothing was sent on it for `KEEPALIVE` (15 s) a comment line is sent (section 7);
  - a response in flight when its channel passes `LIFETIME` runs to its end (section 9).
- [ ] And these against the SDK core:
  - a non-idempotent request answered with `counter_too_old`, `unknown_channel` or `bad_frame` is not resent by the channel and ends as `request_rejected` (section 8.2);
  - after `unknown_channel` or `bad_frame` on a non-idempotent request that is not a Turn no handshake leaves the SDK, and the caller's next request makes one (section 8.2);
  - an idempotent request answered with `unknown_channel` or `bad_frame` is resent on a new channel, opened by that resend (section 8.2);
  - an idempotent request answered with `counter_too_old`, `unknown_channel` or `bad_frame` on every send is sent three times in total and ends as `channel_failed` (section 8.2);
  - a response in flight on a channel finishes after another request on that channel was answered `bad_frame` (sections 8.2 and 9);
  - after a channel was replaced, `unknown_channel` for an idempotent request sent on the old one leaves the new channel in use: the request is resent on it and no handshake is made (section 8.2);
  - two requests made at once without a channel make one handshake (section 9);
  - on a page whose referrer policy is `unsafe-url`, neither the handshake request nor a tunnel request carries a `Referer` header or a cookie (section 11);
  - a stream that ends before FIN yields `stream_broken` (section 7);
  - a response on which no byte arrives for `IDLE_MAX` (45 s) after its headers is aborted and yields `stream_broken`, and a response that carries only comment lines stays open (section 7);
  - a response body larger than `MAX_EVENT` is reassembled exactly from several frames, and is not handed to the caller when the last frame is missing (section 7);
  - a request sent before a channel rotation finishes on the old channel (section 9).
