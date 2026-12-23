# History bound to the backend's End User and the Browser Key

An Assistant created in `browserKey` mode keeps each Conversation with two holders at once: the End User that the Organization's backend authenticates, and the Browser Key of the browser that created it. A token that the backend mints for a known End User ID therefore opens nothing created in another browser. We chose this because an Organization backend that signs in its End Users still cannot vouch for which device a request comes from, and a copied or freshly minted token alone must not reveal a history. The byte-exact rules are in section 6 of [docs/spec/browser-key.md](../spec/browser-key.md); the proof itself is the one of [ADR 0006](0006-browser-key-proof-bound-to-the-channel.md).

## Decision

- **Mode.** `access` is `endUser`, `browserKey` or `noBackend`, set at creation and never changed (409 `accessModeImmutable`). A `browserKey` Assistant follows the rules of `endUser`: Prompt Variables, usage groups and the End User limits, and no `publicAccess`. The Console, `embed-server create-assistant --access browserKey` and the API offer it; after creation the Console shows it read-only.
- **Token.** The backend's Session Token route and its contract do not change. For a `browserKey` Assistant the enclave seals `keyBound: true` among the claims, which the backend never reads. The public mint route refuses a `browserKey` Assistant, and a `browserKey` Assistant refuses a token without `keyBound`.
- **Proof.** The page creates its client with `getSessionToken` and `browserKey: true`. The SDK keeps a Browser Key as for `noBackend` and sends the proof of purpose `request` on every request. Any valid key is accepted: the key selects the history, it does not authenticate. A request without the proof gets 401 `browserKeyRequired` with a message that tells an older integration what to change.
- **Holder.** The enclave derives a digest of the public key and the End User hash, keyed by the root key, so two End Users of one browser store different digests, and the holder `SHA-256(label ‖ endUserHash ‖ digest)`. Every operation on a Conversation, its entries, Contextual Updates, images, documents, Client Tool rounds, the cancel of its running Turn and the continuation of a realtime dictation on a new channel, is scoped by the holder; another key's Conversation answers as absent. The associated data of every sealed record names the holder, so a record moved to another key's Conversation fails its integrity check. Without a key the holder is the End User hash, so `endUser` and `noBackend` records keep their bytes.
- **End User wide.** Usage records and holds, the daily token limit, concurrent Turns, unsent documents, the dictation place, the backend's metadata search and erasure, and Retention all stay by End User, across keys.
- **Schema.** Migration 026 adds `conversations.browser_key_digest` (32 bytes or null) and `conversations.holder_hash`, a stored column that PostgreSQL generates from it and `end_user_hash`, with two indexes on the holder. The unique Conversation ID stays per End User, so a second key that picks an ID the first holds gets 404 `conversationNotFound`.
- **Rollback floor.** The first release with this decision is the rollback floor once a `browserKey` Assistant exists (release checklist row 20), and migration 026 is never rolled back.

## Considered Options

- **The backend puts the Browser Key in the token.** Rejected: it changes the backend contract, so every Organization backend would have to read a key from the page and pass it on, and a backend that forgets it opens every history again.
- **An End User ID derived from the backend's ID and the key.** Rejected: usage, limits, erasure and metadata search would split by browser, and an End User could multiply their daily allowance by making keys.
- **A database trigger that fills the holder.** Rejected for a generated column, which also fills rows written by the previous release and leaves no copy of the derivation to drift.
- **A preparation release that reads `browserKey` and refuses it.** Rejected for a rollback floor: one release and one deploy, at the cost of no rollback below it once the mode is in use.

## Consequences

- **What the key proves.** A browser profile, not a person. Whoever uses that profile while the backend signs them in as the End User reads its Conversations, and so does any script that runs on the page, now or later. Clearing the site's data, another browser or a browser that drops the key starts an empty history; the old one stays until Retention deletes it or the backend erases it.
- **What the backend still sees.** The backend that signs in the End User chooses the End User ID, so it can make its own key and start a history for anyone, but it cannot open one created in another browser. Its metadata search lists IDs, dates and counts of every key's Conversations, and its erasure deletes them.
- **What configuration discloses.** What the Assistant's configuration sends to the model, the prompt, Prompt Variables, Contextual Updates and Client Tool results, is disclosed by that configuration in every browser; the key protects stored history, not what the page chooses to send.
- **Release order.** Each step starts only after the one before it is done, so no Member can create a `browserKey` Assistant before an SDK that sends the proof is on npm:
  1. Publish protocol, sdk, react and server (checklist row 18). These versions work with the service before migration 026: the integration tests and the Chromium test of the service deployed on 2026-12-17 (`a49e97d`) pass with them. On an `endUser` Assistant the SDK sends the proof only if the page asks for `browserKey`, and that service ignores it. That service refuses a document with `access` (400 `invalidRequest`), so `embed-server create-assistant --access` and the `browserKey` and `noBackend` choices of the Console fail until step 3, and nothing else changes.
  2. Wait until `npm view` shows the new version of each of the four packages. At the 0.4.0 release one package took about 9 minutes after the Publish run.
  3. Deploy the service with migration 026. From then on the API and the CLI offer the mode.
  4. Then make the Console build that offers the mode the production deployment.
  5. Then publish the integration guides of issue #225.

  The stored-in-the-clear table of the guarantee names the two columns of migration 026 in the same change as the migration, as for migrations 024 and 025. Checklist row 9 is checked through migration 026 before the docs are published and again after the deploy of step 3.
