# 20: Encrypted channel in the service and the SDK core

**What to build:** the channel from the specification, built into the service and into the framework-free SDK core, so it works the same in a browser and in Node (the server package). The browser and the Organization's backend send every request body, and receive every stream event, through it. That includes Turns, history, Contextual Updates, token minting (it carries Prompt Variables), Assistant configuration and Knowledge Base documents. The frontend developer writes no code for it. In this ticket the enclave key is derived from the local root key, and its quote binding arrives with attestation.

**Blocked by:** 03 (Encrypted channel specification), 08 (Walking skeleton).

**Status:** ready-for-agent

- [ ] Both implementations pass every test vector in the specification.
- [ ] All content-bearing endpoints refuse plaintext bodies.
- [ ] A recorded session replayed to the service is refused.
- [ ] An observer of the HTTP traffic in a test sees no message content, prompt or Prompt Variable.
- [ ] Works in a browser test environment and in Node.
- [ ] An SDK test: after an enclave restart the next Turn is delivered once, and the caller is shown no error.
