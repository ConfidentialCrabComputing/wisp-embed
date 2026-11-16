# Content is protected by an application-layer channel, not by TLS bound to the quote

The SDK encrypts every request body and stream event to a key-agreement key that the enclave binds into its quote. Where TLS terminates does not matter. A browser cannot see the certificate of its own connection, so a TLS certificate bound into the quote, as specified for wisp-proxy, could be checked by an auditor but never by the SDK before it sends. The browser's check is what the product sells.

## Considered Options

- **In-enclave TLS with the certificate key in the quote** (the wisp-proxy plan, where wisp-agent is the client and reads the peer certificate in Node). Rejected here: a browser cannot verify it, and it depends on a custom domain and in-enclave termination that were never built on the hosting provider.

## Consequences

- Paths, headers, sizes and timing are visible to whoever terminates TLS, so they carry only opaque ids.
- The channel is our own protocol on WebCrypto. It needs a written specification, test vectors and replay protection.
- The Organization's backend uses the same channel through the server package, not plain HTTP, for anything carrying prompts, Prompt Variables, Conversations or Knowledge Base documents.
