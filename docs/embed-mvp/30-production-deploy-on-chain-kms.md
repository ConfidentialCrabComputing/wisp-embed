# 30: Production deploy on dstack on-chain KMS

**What to build:** the service runs in a TEE instance of its own, separate from wisp-proxy, deployed from its first release on dstack's on-chain KMS with its own application contract (see ADR 0002). Allowing an image is a public transaction. The root key is derived from the enclave's application key, so it survives new images. The channel key-agreement key is not: it is generated fresh for every handshake (see ADR 0001). The service's CI captures the Embed pins, signs them with the Embed pins key (an Ed25519 key of its own, not the proxy's), and publishes them to pins-worker under the contract documented in 02. This ticket creates that workflow and the key. The SDK fetches the pins again for every handshake and stops for good when the image that answers fails them (ticket 21), and it fetches the pins only after the handshake answer has arrived (spec section 3.4, check 2), so a deploy stops the old image first and follows these steps, with a margin `PINS_MARGIN` of 120 seconds:

1. Every running instance of the service is stopped, whatever its image, including one that does not answer handshakes yet (left by a deploy that did not finish). This is "the old image" below. A Turn it was executing is the Turn interrupted by a restart of ticket 32.
2. Not sooner than `HANDSHAKE_WAIT` (30 seconds, spec section 3.4) after the old image stopped, CI publishes a pins file whose only active set is that of the new image.
3. The new image answers no handshake until `PINS_MARGIN` after that publish.

Step 2 waits because a client that got the old image's last answer has its pins within `HANDSHAKE_WAIT` of its handshake request (spec section 3.4, check 2), so it still reads the old image's set. Step 3 waits because `PINS_MARGIN` is the time pins-worker's store may take to show a published file to every reader, with room to spare: the store is eventually consistent and names no upper limit, and a client that reads the old file after the new image answered stops for good. The margin is therefore not a guarantee, and this is accepted for the MVP (spec section 3.4, check 2): the store is Workers KV, which shows a write to other locations after about 60 seconds, and an SDK instance that still reads the old file after the margin stops with `attestation_failed` until a new instance is created (a page reload). If the worker of ticket 02 turns out to need longer, the number changes here. If this happens in practice, the Embed pins move to a strongly consistent store (a Durable Object in pins-worker), and `PINS_MARGIN` goes away. `PINS_MARGIN` is not tied to `HANDSHAKE_WAIT`.

Between step 1 and the end of step 3 nobody answers, on the handshake route or on the tunnel route, for about two and a half minutes. Requests in that time end as `channel_failed`, or as `response_lost` when the client sent them on a channel it still held (spec section 8.2); never as `attestation_failed`. This pause is accepted for the MVP.

The pins file has one active set at every moment. So CI never reads the published file to learn anything, and the host cannot run the retired image and pass the pins once step 2 is done and the store shows the file to every reader.

A deploy that stopped at any step is run again from step 1, also when the next deploy is of another image. Every step can be repeated: stopping when nothing runs does nothing, and publishing the same set again changes nothing for a client (the file is signed again with a higher version, since pins-worker refuses a version that is not newer). CI takes the version from its own clock (the Unix time of the publish), so it reads nothing to choose it. Going back to the previous image is a deploy of that image. On the first deploy there is no old image, and step 1 does nothing.

Along with the pins, CI publishes the source and build of every allowed compose hash. A managed PostgreSQL sits in the same region as the service and wisp-proxy, fixed at the first deploy, with backups kept 7 days and no longer. There is one instance; a second needs requests routed by channel id to the instance that holds the channel (see ADR 0001) and the running Turn shared between instances (ticket 32). The timelock on the contract is planned and not built.

`MEMBER_JWT_ISSUER`, `MEMBER_JWKS_URL`, `MEMBER_JWT_AUDIENCE` and `CONSOLE_ORIGINS` are literals in the measured compose, like the other trust values (issue #49). Backend enrollment (issue #49) lands before the first production Organization is created.

**Blocked by:** 13 (Encryption at rest), 21 (Service attestation and SDK verification), 22 (Service verifies wisp-proxy's attestation), 29 (Embed service credential).

**Status:** ready-for-agent

- [ ] The service runs under its own on-chain application contract. Allowing a compose hash is a public transaction.
- [ ] A redeploy of a new allowed image reads all previously stored Conversations.
- [ ] CI publishes pins signed with the Embed pins key, and the source and build reference for each allowed compose hash.
- [ ] An SDK on a real non-localhost page verifies the deployed enclave and completes a Turn end to end through wisp-proxy to a TEE model.
- [ ] The database is in the service's region, and its backups expire after 7 days.
- [ ] A restart or redeploy mid-Conversation loses nothing.
- [ ] At no moment does the published pins file have two active sets.
- [ ] The new set is published not sooner than `HANDSHAKE_WAIT` after the old image stopped, and the new image answers its first handshake not sooner than `PINS_MARGIN` after that publish.
- [ ] After a deploy the published pins file has no active set for the retired image.
- [ ] A deploy stopped after any of its steps and run again from step 1, or followed by a deploy of another image, ends with one instance running, the new image answering and its set the only active one.
- [ ] A request made during the pause of a deploy ends as `channel_failed`, or as `response_lost` when sent on a channel the client still held, and never as `attestation_failed`.
- [ ] An SDK instance created before a redeploy completes a Turn after it without `attestation_failed`.
- [ ] The deployed service calls wisp-proxy with the service credential, never an end-user JWT.
