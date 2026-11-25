# 27: Console: Clerk sign-in and Assistant screens

**What to build:** a single-page Console in the same repo. Members sign in through Clerk; an Organization is a Clerk Organization. Sign-in, invitations and the member list are Clerk's own components, and all Members are equal. The service verifies the Member's Clerk token as wisp-proxy does, and accepts it for Assistants, the Knowledge Base, models, usage, and API-key listing and revocation. It refuses it for minting Session Tokens, creating API keys, rotating the enrollment key, and listing or deleting Conversations (issue #49). The Console calls the same API as an Organization's backend, through the encrypted channel. It has a list of Assistants and one form per Assistant: prompt, Client Tools (name, description, JSON Schema parameters, timeout), model from the catalogue, limits, retention, origins and dictation on or off. The form is saved as a whole and is live at once. The form says when the Assistant's model was withdrawn and moved to the default. There are no roles, versions, change log, playground or view of Conversations.

**Blocked by:** 10 (Model catalogue), 20 (Encrypted channel implementation).

**Status:** ready-for-agent

- [ ] A Member signs in, invites a colleague and removes them, using Clerk components.
- [ ] A Member creates an Assistant, edits every field, saves, and the next Turn uses the change.
- [ ] HTTP API test: a Member's Clerk token gets 403 on Session Token minting, API-key creation, enrollment-key rotation and backend Conversation listing and deletion, where an authorized API key succeeds. Member key listing and revocation succeed, and revoking the last full-access key stays refused.
- [ ] A Member's token from one Organization cannot reach another's Assistants.
- [ ] The Console's traffic goes through the encrypted channel.
