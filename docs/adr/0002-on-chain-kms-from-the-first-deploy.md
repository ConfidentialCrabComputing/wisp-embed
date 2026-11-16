# On-chain KMS from the first deploy, timelock later

Every stored Conversation is encrypted under a root key derived from the dstack application key, and any image the application allows obtains that key, so whoever controls the allowed images can read all stored history without serving a browser. For the MVP we accept that Wisp can do this, but only visibly: the service runs on dstack's on-chain KMS with its own application contract, so allowing an image is a public transaction with published source. A timelock on that contract, which would make it prevention rather than detection, comes later.

## Considered Options

- **The provider's central KMS for the MVP, on-chain later.** Rejected: the application id is the contract address, so moving on-chain changes every key and makes stored history unreadable without a key hand-over.
- **Timelock from the start.** Deferred: every release would wait for the delay, and the MVP should not.

## Consequences

- Adding the timelock later is a change of contract ownership. The application id and all keys stay the same.
- The wisp-proxy model (Wisp-signed pins, no public governance) is not enough here because the proxy stores nothing, while this service stores history that a new image could read retroactively.
