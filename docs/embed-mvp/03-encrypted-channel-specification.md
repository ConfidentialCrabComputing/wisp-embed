# 03: Encrypted channel specification with test vectors

**What to build:** a written specification of the application-layer channel between the SDK (browser or Node) and the Embed enclave, with test vectors, written before any implementation (see ADR 0001). For every handshake the enclave generates a fresh P-256 key-agreement key, held only in memory, and binds that key's hash and the client's nonce into the report data of a fresh quote (see ADR 0001). The client verifies the quote, agrees a channel key through WebCrypto, and from then on every request body and every stream event is encrypted with AES-GCM under a per-channel counter that defeats replay. The owner's decisions on the key, the tunnel, counter order and padding are recorded in ADR 0001; the spec makes them byte-exact.

**Blocked by:** None (can start immediately).

**Status:** done — see `docs/spec/encrypted-channel.md`

- [x] The spec covers how the key is derived and bound into report data, the handshake and nonce freshness, the KDF, framing for request bodies and for SSE events, counter and replay rules, channel lifetime and re-handshake, and error cases.
- [x] It says which parts are visible to whoever terminates TLS (paths, headers, sizes, timing) and requires that these carry only opaque ids.
- [x] Test vectors with fixed keys and nonces cover the handshake, request encryption, stream event encryption and a rejected replay.
- [x] Every primitive is available in browser WebCrypto and in Node.
