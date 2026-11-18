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
- [ ] An SDK test: after an enclave restart the next Turn is delivered once, and the caller is shown no error.
