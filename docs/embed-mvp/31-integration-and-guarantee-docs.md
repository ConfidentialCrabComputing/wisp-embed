# 31: Integration requirements and guarantee documentation for Organizations

**What to build:** the documentation an Organization integrates from and shows its security owner.

- **Guarantee.** It names every attested TEE that processes a Conversation: the Embed service, the hosting provider's gateway, wisp-proxy, and the TEE model and dictation providers with their regions. It also covers how to check published measurements against source, encryption at rest, retention and erasure, and no content in logs. It states plainly that voice calls left on another provider do not get these guarantees and must not be presented as if they did.
- **Integration requirements.** These are not enforced by the service. Confirm every side-effecting action on a card that shows the actual call arguments. Check permissions in the Organization's API on every Client Tool call. Put nothing in prompts, Prompt Variables or tool results that the End User or model must not see. Render Markdown replies without raw HTML and without loading resources from outside the Organization's origins.
- **Quick start.** The backend mints a token through the server package, the frontend uses the React SDK, and Assistants are configured over the API or in the Console, with the staging-then-production flow for prompt changes.

**Blocked by:** 30 (Production deploy on dstack on-chain KMS).

**Status:** ready-for-agent

- [ ] The guarantee names each TEE in the chain and the deployed region.
- [ ] Every integration requirement from the PRD is listed with the reason it matters.
- [ ] The quick start is followed once end to end against the deployed service by someone who did not write it.
- [ ] Nothing in the docs depends on Inflow's domain.
