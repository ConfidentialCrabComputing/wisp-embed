# Content is protected by an application-layer channel, not by TLS bound to the quote

The SDK encrypts every request body and stream event to a key-agreement key that the enclave binds into its quote. Where TLS terminates does not matter. A browser cannot see the certificate of its own connection, so a TLS certificate bound into the quote, as specified for wisp-proxy, could be checked by an auditor but never by the SDK before it sends. The browser's check is what the product sells.

The key-agreement key is a fresh P-256 key for every handshake, held only in enclave memory and never derived from the application key. Each handshake gets its own quote, whose report data carries the hash of that key and the client's nonce.

There are two public routes: one for the handshake and one tunnel, `POST /v1/c/{channelId}`, for everything else. Inside the sealed body is an ordinary request (method, path, headers, body) that the enclave passes to its normal router, and every response is a stream of sealed frames; a response without a stream is one frame. Credentials of every kind travel inside the seal. Only channel errors (unknown channel, bad frame, rejected counter) are in the clear; application errors are sealed.

Requests may arrive out of order. The enclave keeps the highest counter seen and a 1024-bit window below it, and rejects a duplicate or a counter older than the window, each with its own error code. A counter older than the window says nothing about execution, since the enclave no longer remembers it, and the errors in the clear can be forged by whoever terminates TLS. Two rules follow. The channel resends a request by itself, resealed under a fresh counter or a new channel, only when its method is idempotent (GET, HEAD, PUT, DELETE); for any other method an old counter, an unknown channel or a bad frame ends the request with `request_rejected`. After `request_rejected` for a Turn, the SDK reads the Conversation and sends the Turn again, once, if its message is not there; it recognises the message by an id it generated and sent with the Turn. A duplicate means a copy of the frame was already accepted, since a client never reuses a counter (an intermediary may have retried the POST), so the client does not resend and reports the response as lost; a Turn is not resent then. No request is resent after any sealed response event. Within one response stream the order is strict, and a gap, a reordering or a stream cut before its terminal event is an error.

Plaintext is padded from v1, and the frame carries the padding length. Stream events are padded to 64-byte blocks, and text deltas are coalesced over 50 ms. Request bodies are padded to the next power of two, at least 256 bytes. Without this, each encrypted text delta gives away the length of its token, which is enough to reconstruct a large share of streamed answers (Weiss et al., "What Was Your Prompt?", USENIX Security 2024).

## Considered Options

- **One REST path per operation.** Rejected: credentials cannot be visible, so they move inside the seal anyway, and what is left in the clear, the method and path, only names the operation. Size and timing still roughly show the kind of call (a dictation looks like a dictation); the tunnel hides the operation's name and ids.
- **Strict counter order.** Rejected: the browser streams a Turn while it sends a Contextual Update or a dictation, and the server package mints tokens for many End Users over one channel. Parallel fetches arrive in any order, so strict order would turn into a queue in the client.
- **No padding in v1, a padding policy later.** Rejected: adding padding later changes the frame format, which needs a new protocol version and SDK updates at every customer, while the token-length leak is there from the first stream.

- **A static P-256 key derived from the application key.** Rejected: a leak of the application key, or the key itself, would decrypt every recorded channel, since this key does the encryption. wisp-proxy can keep a static key because its key only signs. dstack's `getKey` also does not derive P-256, so a static key would need a custom derivation of our own. A quote per handshake adds no latency we could measure on the deployed proxy (`/attestation` and `/info` both answer in about 1.3–1.5 s; the time goes to the connection and the gateway).

- **In-enclave TLS with the certificate key in the quote** (the wisp-proxy plan, where wisp-agent is the client and reads the peer certificate in Node). Rejected here: a browser cannot verify it, and it depends on a custom domain and in-enclave termination that were never built on the hosting provider.

## Consequences

- Whoever terminates TLS sees the two routes, the opaque channel id, padded sizes, the number of events, timing and transport errors, and never credentials, tenant ids, operation names or content.
- Channel state and the handshake key live in one instance's memory. A second instance needs requests routed by channel id to the instance that holds the channel; otherwise clients handshake again and again. With one instance this costs nothing; it is settled when a second instance is needed.
- An enclave restart drops every channel, so the client needs a new handshake. Each handshake costs a quote and about 80 KB of attestation response, mostly `tcb_info`, which the spec may move out of the handshake.
- The channel is our own protocol on WebCrypto. It needs a written specification, test vectors and replay protection.
- The Organization's backend uses the same channel through the server package, not plain HTTP, for anything carrying prompts, Prompt Variables, Conversations or Knowledge Base documents.
