# 31: Integration requirements and guarantee documentation for Organizations

**What to build:** the documentation an Organization integrates from and shows its security owner.

- **Guarantee.** It names every attested TEE that processes a Conversation: the Embed service, the hosting provider's gateway, wisp-proxy, and the TEE model and dictation providers with their regions. It also covers how to check published measurements against source, encryption at rest, retention and erasure, and no content in logs. It states plainly that voice calls left on another provider do not get these guarantees and must not be presented as if they did.
- **Integration requirements.** These are not enforced by the service. Confirm every side-effecting action on a card that shows the actual call arguments. Check permissions in the Organization's API on every Client Tool call. Put nothing in prompts, Prompt Variables or tool results that the End User or model must not see. Render Markdown replies without raw HTML and without loading resources from outside the Organization's origins.
- **Direct-access guarantee (issue #49).** Under #44's enclave-derived root key, measured configuration (`MEMBER_JWT_ISSUER`, `MEMBER_JWKS_URL`, `MEMBER_JWT_AUDIENCE` and `CONSOLE_ORIGINS` as literals) and production override refusals, and #36's proxy verification, Wisp has no direct credential path to stored history without authorizing a new image on chain under ADR 0002. Until all of these hold, use the wording that Wisp has access through Member sign-in and provisioning.
- **Enrollment checks (issue #49).** The backend keeps the key ID of every key it received, from enrollment and from its own key creation. Right after its first enrollment, before it creates other keys, it lists the API keys. An active key whose ID it did not receive means the operator substituted the enrollment key at creation: do not use that Organization. After a leaked full-access key or a stolen enrollment private key, rotate with `revokeOtherKeys: true`, which revokes every other key in the same transaction.
- **Organization identity authority.** The Organization's backend can mint a Session Token for any End User id, so it can act as any End User. The service gives no independent End User authorization. This conflicts with PRD History, user story 13 and ticket 19's wording on privacy from the End User's company; record it for the owner.
- **Path 8: configuration-mediated disclosure.** Members, Wisp's Clerk administrators, Clerk and the Console host can change an Assistant's configuration. `requestAssembly.ts` sends the current prompt with stored history, so a later legitimate Turn can disclose earlier content through existing Client Tool handlers or rendered output. Integration requirement: read-like Client Tool handlers do not send their arguments to third parties. Allowed origins, retention and catalogue-bound model selection do not give a history credential.
- **Quick start.** The backend mints a token through the server package, the frontend uses the React SDK, and Assistants are configured over the API or in the Console, with the staging-then-production flow for prompt changes.

**Blocked by:** 30 (Production deploy on dstack on-chain KMS).

**Status:** ready-for-agent

- [ ] The guarantee names each TEE in the chain and the deployed region.
- [ ] Every integration requirement from the PRD is listed with the reason it matters.
- [ ] The quick start is followed once end to end against the deployed service by someone who did not write it.
- [ ] The guarantee documents path 8 as a remaining disclosure risk during legitimate Turns, names the Organization's identity authority, and conditions the direct-access guarantee on #44 and #36.
- [ ] Nothing in the docs depends on Inflow's domain.
