# 30: Production deploy on dstack on-chain KMS

**What to build:** the service runs in a TEE instance of its own, separate from wisp-proxy, deployed from its first release on dstack's on-chain KMS with its own application contract (see ADR 0002). Allowing an image is a public transaction. The root key is derived from the enclave's application key, so it survives new images. The channel key-agreement key is not: it is generated fresh for every handshake (see ADR 0001). The service's CI captures the Embed pins, signs them with the Embed pins key (an Ed25519 key of its own, not the proxy's), and publishes them to pins-worker under the contract documented in 02. This ticket creates that workflow and the key. The SDK fetches the pins again for every handshake and stops for good when the image that answers fails them (ticket 21), and it fetches the pins only after the handshake answer has arrived (spec section 3.4, check 2), so a deploy follows these steps, with a margin `PINS_MARGIN` of 60 seconds:

1. CI publishes a pins file in which the set of the old image and the set of the new image are active and no other set is. The old image is the one that answers handshakes when the deploy starts, so a set left active by a deploy that did not finish is withdrawn here.
2. The new image answers no handshake until `PINS_MARGIN` after that publish.
3. The old image stops answering.
4. Not sooner than `PINS_MARGIN` after the old image stopped, CI publishes a pins file in which the old image's set is not active. The deploy is not finished until this is done.

60 seconds is the time pins-worker's store may take to show a published file to every reader. The client fetches the pins after the handshake answer (spec section 3.4, check 2), so the margin covers the store alone; if the worker of ticket 02 turns out to need longer, the number changes here. While both sets are active the order in which a client fetches the pins and makes the handshake does not matter. Once the old image's set is not active, the host cannot run the retired image and pass the pins.

Along with the pins, CI publishes the source and build of every allowed compose hash. A managed PostgreSQL sits in the same region as the service and wisp-proxy, fixed at the first deploy, with backups kept 7 days and no longer. There is one instance; a second needs requests routed by channel id to the instance that holds the channel (see ADR 0001). The timelock on the contract is planned and not built.

**Blocked by:** 13 (Encryption at rest), 21 (Service attestation and SDK verification), 22 (Service verifies wisp-proxy's attestation), 29 (Embed service credential).

**Status:** ready-for-agent

- [ ] The service runs under its own on-chain application contract. Allowing a compose hash is a public transaction.
- [ ] A redeploy of a new allowed image reads all previously stored Conversations.
- [ ] CI publishes pins signed with the Embed pins key, and the source and build reference for each allowed compose hash.
- [ ] An SDK on a real non-localhost page verifies the deployed enclave and completes a Turn end to end through wisp-proxy to a TEE model.
- [ ] The database is in the service's region, and its backups expire after 7 days.
- [ ] A restart or redeploy mid-Conversation loses nothing.
- [ ] During a deploy both pin sets are active from `PINS_MARGIN` before the new image answers its first handshake until `PINS_MARGIN` after the old image has stopped answering.
- [ ] After a deploy the published pins file has no active set for the retired image.
- [ ] A deploy started after one that stopped before its step 4 publishes a pins file with exactly two active sets.
- [ ] An SDK instance created before a redeploy completes a Turn after it without `attestation_failed`.
- [ ] The deployed service calls wisp-proxy with the service credential, never an end-user JWT.
