---
description: "What Wisp Embed guarantees about an End User's Conversations, who can see what, how to check it, and where it stops."
sidebar_label: "The guarantee"
---

# The Wisp Embed guarantee

What Wisp Embed guarantees about an End User's Conversations, who can see what, how to check it, and where it stops. Written for an Organization's security owner. Integration requirements are in [integration-requirements.md](integration-requirements.md); the integration itself is in [quick-start.md](quick-start.md).

> **Status (2026-11-27): this is the guarantee of the finished production deploy (ticket 30, issue #44), which is still open.** Until it closes, these parts are not yet true in production:
>
> - **Wisp can still reach End User history through Member sign-in and provisioning.** Until every condition under [Who can read an End User's history](#who-can-read-an-end-users-history) holds in production, treat Member sign-in (Clerk) and provisioning as trust assumptions: Members, Wisp through its Clerk instance, the operator routes and whoever serves the Console, and Clerk itself can read any End User's history.
> - Member sign-in uses Clerk's development instance, not the production one.
> - The service calls wisp-proxy with a Wisp user's refresh token, not the Embed service credential (ticket 29, issue #7), and sends wisp-proxy neither the Clerk organization ID nor the Assistant's keyed hash described below.
> - The managed PostgreSQL database in the service's region, with backups kept 7 days, is not set up; the backup promise below has nothing behind it yet.
> - Both source repositories are private, so the release records, source and build of each allowed compose hash cannot be read from outside. The release of the running compose hash also names the Deploy run's commit as its source, not the commit the image was built from.
> - No run of the Deploy workflow has completed.
>
> The [release checklist](release-checklist.md) records where each claim stands against the deployment.

## In one paragraph

A Conversation is processed inside TEEs (machines whose code is measured and signed by the CPU): the Embed service, the gateway of its hosting provider in front of wisp-proxy, wisp-proxy, and the model and dictation providers behind it. The browser checks the Embed service's measurement before it sends anything, the Embed service makes no model call without a passed check of wisp-proxy's measurement, renewed every 15 minutes (a check is trusted for at most 16, while the next one runs), and wisp-proxy checks the dictation provider's on every clip. **For chat, the verified chain ends at wisp-proxy**: that the model providers run in a TEE is their own claim, which nobody in the chain checks yet. Everything an End User writes is encrypted inside the Embed service before it is stored, with keys that exist only inside it. Nothing in logs carries content. Three powers stay that the code does not remove, and all three are named below: the Organization's own backend can act as any of its End Users, whoever holds the enrollment private key or one of the Organization's passkeys can activate API keys and approve Members, and whoever can change an Assistant's configuration can steer later answers over earlier history.

## Who processes a Conversation

| Step | What it is | Runs on | Sees content | Checked by | Region |
|---|---|---|---|---|---|
| End User's browser | The Organization's page with the Wisp SDK | The End User's device | Yes | — | — |
| TLS terminators in front of Embed | Cloudflare (`api.embed.usewisp.io`), then Phala Cloud's gateway | Cloudflare; Phala gateway TEE | **No**: only the metadata listed under [What travels outside the seal](#what-travels-outside-the-seal) | — | Not relevant: no content |
| Embed service | This repository's service, on its own on-chain application (`0x5e4bd8991Dcd8598c16510AaaAF77822D05915B5`) | Phala Cloud node `prod9`, Intel TDX, dstack 0.6.5 | Yes, in enclave memory | The browser SDK, on every channel | Not published: Phala names the node, not its location (deployment record of issue #44, 2026-11-26) |
| Phala gateway in front of wisp-proxy | TLS between Embed and wisp-proxy ends here | Phala gateway TEE | **Yes**, in the clear inside that TEE | Attested as part of Phala's platform, not by Embed | Not published: the gateway serves node `prod9`, whose location Phala does not name (deployment record of issue #44, 2026-11-26) |
| wisp-proxy | Wisp's model router (application `366d10efa0f7d2af57676742b79af3c069d730c9`) | Phala Cloud node `prod9`, Intel TDX | Yes | The Embed service, every 15 minutes | Not published (same record) |
| Chat model providers | RedPill for every model in the catalogue; Tinfoil as the second provider of `deepseek-v4-1-flash` | The provider's TEE | Yes | **Nobody yet**: wisp-proxy does not verify chat providers | Not published (RedPill: [source](https://cloud.phala.network/cases/redpill); Tinfoil: [source](https://tinfoil.sh/security-and-privacy-faq); both retrieved 2026-11-16) |
| Dictation provider | Whisper large v3 (`openai/whisper-large-v3`) on RedPill | RedPill's TEE | Yes (the audio and the transcript) | wisp-proxy, by RedPill's per-response attestation receipt | Not published (same RedPill source, retrieved 2026-11-16) |

- **Regions.** No provider in this chain publishes the region of its TEE machines, and Wisp does not infer one from a host name. The Embed service and wisp-proxy run on the same Phala node. When a provider publishes its region, the model catalogue (`packages/service/catalogue.json`, fields `region`, `regionSource`, `regionRetrievedAt`) and this page are updated; `GET /v1/models` returns each model's provider and region pairs, `null` for unpublished.
- **One region.** The service runs in one region beside wisp-proxy, with no choice of residency. Residency elsewhere, the EU included, would be a separate deployment.
- **The model list is fixed by the deployed image.** Production reads the catalogue bundled in the image; nothing outside the measured configuration can change it. Each Assistant names one model of that catalogue. A Turn goes to that model's first provider, and moves to the next listed provider only when the first fails before answering.
- **Chat providers are not verified.** wisp-proxy verifies the transcription provider's TEE on every request and refuses the transcript when the check fails. For chat it calls the provider's ordinary endpoint; that the provider runs the model in a TEE is the provider's own claim, not something Wisp checks today. This is open work in wisp-proxy.

## Trust boundaries

1. **Browser to Embed.** Every request travels in an encrypted channel set up with the Embed service itself, not with whoever terminates TLS. For each channel the service generates a fresh key and proves in a TDX quote that this key lives in an enclave running the measured image. The SDK checks the quote (Intel's signatures and revocation lists, collateral fetched from Wisp's PCCS proxy, never from the service) and the measured identity (MRTD, compose hash, application ID, image digest) against the **Embed pins**, a file signed with Wisp's Embed pins key. Only then does it send. It checks again on the first request once a channel is 15 minutes old or after a Session Token renewal. The Organization's backend uses the same channel through the server package.
2. **Embed to wisp-proxy.** The Embed service fetches wisp-proxy's quote with a fresh nonce on start and every 15 minutes, and checks it against **wisp-proxy's pins**, signed with a separate key whose public half is part of Embed's measured configuration. Pins older than 30 days are refused, and so are pins with a lower version than the one built into the Embed release or than the highest seen since the service started; that last mark is kept in memory, so a restart forgets it. A failed check closes the gate: Turns end `modelUnavailable` and no content leaves until a check passes.
3. **Inside Phala's gateway.** TLS from Embed to wisp-proxy terminates in Phala's gateway TEE, so content is in the clear inside that gateway. This is why the gateway is in the table above.
4. **wisp-proxy to providers.** See the last two rows of the table: transcription is verified, chat is not.

Beside the content, wisp-proxy receives two identifiers for billing and caching: the Organization's Clerk organization ID when the Organization is linked to one, and a keyed hash of the Assistant ID, which cannot be traced back to the Assistant. The Organization's identifier never reaches a model provider.

## Checking what runs

The browser SDK checks steps 1 and 2 on every channel. Steps 3 to 5 are for an auditor, by hand: the SDK does not read the contract or the releases.

1. **The quote names a compose hash.** The compose hash is the SHA-256 of the deployment manifest (`app-compose.json`), which holds the Docker Compose file with the image pinned by digest and every configuration value as a literal, except four that come from Phala's encrypted environment: the database URL, the operator token, the proxy credential and the switch that keeps a new instance silent during a deploy. Only those four names are allowed, and none of them changes which code runs or which keys it gets.
2. **The Embed pins name the same compose hash.** `https://pins.usewisp.io/embed/signed-pins.json`, signed with Ed25519 key `wisp-embed-pins-1` (public key `R1ImWdEd/nalrCbfq9/W6zZCQkFBuI68+46xDk9uJsM=`, in `packages/sdk/src/embedPins.ts`). It holds exactly one active set: application ID, compose hash, image digest, MRTD and key provider.
3. **The application contract allows the compose hash.** The service gets its root key only from dstack's on-chain KMS, which releases it only to a compose hash the application contract allows. Application `0x5e4bd8991Dcd8598c16510AaaAF77822D05915B5` on Base (chain ID 8453), KMS contract `0x2f83172A49584C017F2B256F0FB2Dca14126Ba9C`, owned by a 2-of-3 Safe (`deploy/embed-app.json`). Allowing a hash is a public `ComposeHashAdded` transaction; `allowedComposeHashes(bytes32)` answers for any hash.
4. **Each allowed hash has a release.** The Deploy workflow publishes a GitHub release `compose-<hash>` before the hash is allowed, with the attested `app-compose.json` (its SHA-256 is the hash) and the pinned Compose file, and records the authorizing transaction. Every allowed hash must have one, or the next deploy stops.
5. **The image digest leads to source.** The Compose file pins `confidentialcrabcomputing/wisp-embed@sha256:<digest>`; the image workflow records which commit built it.

**What this does not give.** Builds are not reproducible: base images are pinned by tag, not digest, and no build provenance is published. The link from an image digest to its source rests on the build workflow's record, not on a rebuild anyone can repeat. wisp-proxy publishes its own verification steps in its repository (`phala/README.md`, "Deploying & verifying wisp-proxy on Phala"), with the same limit.

## Encryption at rest

- **Root key.** Derived inside the enclave from the application key that dstack's KMS releases to an allowed image (`ROOT_KEY_SOURCE=dstack`). In this mode the service refuses to start with a root key from the environment, a dstack endpoint or simulator from the environment, proxy verification turned off, or a database URL without `sslmode=verify-full`. Every allowed image gets the same root key, so a new image reads old Conversations.
- **Content keys.** Derived per request with HKDF-SHA-256, never stored: one key per End User (from the Organization ID and a keyed hash of the End User ID) for their Conversations, and one per Organization for its Assistants, API key names and creators, and Knowledge Bases. There is no key table.
- **Cipher.** AES-256-GCM with a random 12-byte nonce. Each record's associated data binds its purpose and owners: Organization, Assistant, End User hash, Conversation, and the record's position. A row moved to another End User, Organization or position does not decrypt, and the service answers `storedDataIntegrity` instead of falling back to anything.
- **End User IDs** are never stored. The database holds an HMAC of (Organization ID, End User ID) under a key derived from the root key, so the same End User ID in two Organizations gives unrelated values.

### What is stored, and what is in the clear

Sealed (encrypted as above): message text, images, tool calls and results, failure details, Conversation titles, Contextual Updates, the whole Assistant document (name, prompt, Client Tool definitions, model, limits, retention, allowed origins, dictation switch), Organization and API key names, the Member who requested a key, the Clerk user IDs of the approved Members, passkey names, and Knowledge Base files, passages and embeddings.

In the clear, because listing, limits, retention and billing need them:

| Table | Clear columns |
|---|---|
| `organizations` | Organization ID, monthly token limit, creation time, approval time, linked Clerk organization ID, enrollment public key, recovery public key, the key ID of the first API key from `init`; an HMAC binding for the Clerk link, the enrollment key and the recovery key |
| `api_keys` | Key ID, Organization ID, the Assistant IDs the key reaches, creation and last-use times, an HMAC verifier of the secret (none for a pending key), the expiry of a pending key, whether a sealed creator is present |
| `assistants` | Assistant ID, Organization ID (so each Organization's list of Assistants), creation and update times, Knowledge Base revision |
| `conversations` | Conversation ID, an internal key, Organization and Assistant IDs, End User hash, creation and last-message times |
| `conversation_entries`, `contextual_updates` | The Conversation's internal key, sequence number, Organization ID, creation time |
| `conversation_images` | The Conversation's internal key, the message's sequence number, the image's position in it, Organization ID |
| `knowledge_files` | Organization, Assistant, file and upload IDs, byte size, indexing state, passage count, times |
| `usage_records` (the ledger) | Turn or dictation ID, kind (`turn`, `title`, `dictation`), attempt, Organization and Assistant IDs, End User hash, model ID, token counts and whether they are estimated, dictated seconds, time |
| `usage_holds` | Turn ID, Organization and Assistant IDs, End User hash, reserved tokens, expiry |
| `approved_members` | Organization ID, an HMAC of the approved Member's Clerk user ID, creation time |
| `organization_passkeys` | Organization ID, credential ID, credential public key, transports, whether the passkey is synced, signature counter, creation and last-use times, an HMAC binding of the RP ID, Organization, credential ID and public key |
| `enrollment_requests` | Request nonce, Organization ID, time (pruned after 15 minutes) |

The length of every sealed record is visible too, so the rough size of each message, image and file.

Never stored at all: End User IDs, Session Tokens, dictated audio and transcripts, and channel keys. Which Turn is running is kept in memory only, though a usage hold shows that a Turn of that End User was admitted and has not settled.

**The database operator** sees this metadata and its changes over time, and can delete rows or roll them back to an older state, but cannot read or forge content. What that still allows is under [Limits](#limits). The database is a managed PostgreSQL service in the same region as the Embed service, outside the TEE and not part of the trusted chain.

## Retention and erasure

- **Retention is per Assistant**, at least 15 minutes and never zero, at most about 10 years. A Conversation is deleted once that time has passed since its last message (End User message, tool result or stored answer), ended or not. Reading or listing a Conversation does not extend it. The sweep runs every minute and deletes it at the first sweep that succeeds after that time. A failure delays deletion until a later sweep succeeds: the database unreachable, a batch over its time limit, or an Assistant document that does not decrypt (reported as `storedDataIntegrity`). A shortened retention applies to existing Conversations at the next sweep. The minimum exists so a page reload loses nothing; an Organization that wants nothing kept deletes the Conversation when the End User closes the panel.
- **The End User** deletes a Conversation at once through the SDK (`deleteConversation`).
- **The Organization's backend** finds a named End User's Conversations (IDs, dates and message counts only) and deletes some or all of them at once (`POST /v1/assistants/{assistantID}/end-user-conversations/search` and `/delete`, under an API key). Deleting an Assistant deletes its Conversations and Knowledge Base files.
- **Backups** are kept 7 days and no longer: a deleted Conversation is gone from the live database at once and from every backup within 7 days.
- **Kept after deletion:** the usage ledger rows (no content, no Conversation ID), for billing.

## Logs, metrics and traces

Each log line holds only a route class, an HTTP status, a duration and an outcome code from a fixed list. The service writes one per request it answers, and the retention sweep, the wisp-proxy check and the Knowledge Base indexer write their own outcomes the same way; the only other lines say that the service started listening, at which address, or stayed silent during a deploy. It has no metrics or traces. No message, prompt, tool argument or result, audio, transcript, Session Token, API key or End User ID reaches any log, URL path or header outside the seal (credentials travel only in the sealed request); integration tests send marked messages, replies and prompts through successful and failed Turns, and check Session Tokens, End User IDs, Prompt Variables, API keys and dictated audio the same way; they fail if a marker appears in any output.

## Who can read an End User's history

- **The End User**, through the SDK under a Session Token for their End User ID.
- **The Organization's backend.** An API key lists a named End User's Conversations as metadata only, and no API key route returns content. But the backend can mint a Session Token for any End User ID and read that history through the SDK routes: the service trusts the Organization to assert who its End Users are, and gives no independent End User authorization. An End User's privacy from their own company rests on the Organization's backend, not on the code.
- **Not Wisp, directly.** Under the enclave-derived root key, the measured Member sign-in configuration (issuer, key set URL, audience and Console origins written as literals in the measured Compose file), the production refusals above and Embed's verification of wisp-proxy, Wisp has no credential that reads stored history. `init` makes the enrollment key pair, the recovery key pair and the secret of the first API key on the Organization's own machine. It sends the secret only sealed to the TEE, in a request that the enrollment key signs. Wisp's Operator only approves or rejects that request: the Operator cannot change its public keys or its first API key, and never receives an API key. Wisp cannot link a Clerk Organization to an Organization, add a Member or activate an API key: the enrollment key, or a passkey that the enrollment key registered, signs each of these. In the Console, the served page chooses what a passkey signs (next item). Members (signed in through Clerk to the Console) cannot mint Session Tokens, list End User Conversations or activate an API key (next item). For an Organization that makes and uses its keys only with the `embed-server` command, reading history needs a new image allowed on chain, which is visible, or a write to the database (see [Limits](#limits)). For keys made or used in the Console, a changed Console page is a third way (next item).
- **Not through a key a Member requests.** Whoever can act as a Member can only request an API key: the Organization's Members, its Clerk administrators, Wisp through the Console's Clerk application, Clerk itself, and whoever serves the Console, as long as the holder never signs in the Console page. The Console signs in with the Clerk application of every Wisp product, so "Wisp" here means whoever at Wisp administers that application or holds its secret key. A requested key is pending. It has no secret, authenticates nothing, and expires after 24 hours. Only the holder of the enrollment private key, or of one of the passkeys it registered, activates it, in one of two ways. With `embed-server approve` on their own machine, the command reads the pending key from the service through the attested channel and shows the Clerk user ID of its requester. It signs the decision with the enrollment key, and the service creates the secret only then and returns it sealed to that machine, so the secret never passes through code that Wisp serves. In the Console, the page signs the same decision in the browser and shows the secret once. It signs either with the enrollment key file that the holder chooses, or with a passkey of the Organization. A passkey stays in the browser's authenticator and its passkey provider, and the page never receives or exports its private key. But the authenticator shows only a generic prompt, not the decision: the page chooses what the passkey signs. That page is code that Wisp serves, and it loads Clerk's script, which runs in the same page. So whoever serves the page, and Clerk, can make the page sign other decisions: with the key file open in the page, everything the enrollment key gives; with a passkey, the three actions it signs. In both cases they can activate a key and read its secret. The source of the page is open, but a holder who does not trust the served page uses the command instead. The same applies to Organization creation, where the enrollment key, the recovery key and the first API key are made in the page, and to the Console link, Member approvals, the recovery key and rotations done in the Console. A passkey signs only these three actions. Only the enrollment key adds or removes a passkey, and only the enrollment key or the recovery key sets the recovery key or replaces the enrollment key, in the Console or with the command. A rotation signed by the recovery key also removes every passkey. The operating system, the authenticator and, for a synced passkey, the provider that syncs it (for example iCloud Keychain or Google Password Manager) are trusted with the passkey. A full-access API key cannot replace the enrollment key: only the enrollment key or the Organization's recovery key signs a rotation. Approval is the holder's decision. A key that an unknown Clerk user ID requested, once approved and handed over, gives history to whoever controls that user. So the holder checks the requester before approving. Each key records the Member who requested it, and a key created with that key records the same Member.
- **Through an Assistant's configuration.** Whoever can change an Assistant's configuration can steer later Turns over earlier history: Members, Wisp's Clerk administrators, Clerk itself, and whoever serves the Console. Each Turn sends the Assistant's current prompt with the Conversation's stored history, so a changed prompt can make the model repeat earlier content during an End User's later Turns, into the Organization's own Client Tool calls or rendered replies. The integration requirements close the paths that would send it to a third party. Allowed origins, retention and the choice of a catalogue model do not by themselves give anyone the history.

## Dictation

- The End User's clip (at most 2 minutes) goes in one encrypted request to the Embed service, which passes it to wisp-proxy and on to the dictation provider: the same attested path as text. Audio and transcripts are never stored or logged; the ledger records only the seconds.
- wisp-proxy verifies the dictation provider's TEE through a per-response attestation receipt and withholds the transcript when the check fails.
- There is no fallback provider: when the provider is down, dictation fails and the End User types.
- The transcript comes back to the page, not into the Conversation. It becomes Conversation content only when the End User sends it as a message. A model can invent text on silence or noise; showing the transcript before sending is the guard.
- **Voice features served by another provider are not covered.** A voice call, voice agent or speech feature that the Organization runs on any other provider does not go through this chain and gets none of these guarantees. Do not present it as if it did.

## What travels outside the seal

Whoever terminates TLS in front of the Embed service (Cloudflare and Phala's gateway) sees: the two routes (`/v1/handshake` and `/v1/c/{channelID}`), a random channel ID, the handshake (public keys, nonce, quote), transport headers including `Origin`, which names the Organization's site, the client's IP address, padded request and event sizes, the number of events and their timing, and channel error codes. Size and timing still show the rough kind of a call. It never sees a credential, an Organization, Assistant, End User or Conversation ID, an operation name, a status inside the seal, or any content. This applies to the browser's and the backend's channel to Embed only; between Embed and wisp-proxy, Phala's gateway sees content (see [Trust boundaries](#trust-boundaries)).

## Limits

These are accepted for this version.

- **Wisp can allow an image that reads stored history.** Any image whose compose hash the application contract allows gets the root key and can read every stored Conversation without serving a browser. Allowing one is a public transaction on Base by Wisp's Safe, so it is visible, but only after the fact. A timelock that would announce an image before it gets the key is planned and not built.
- **Collateral freshness.** The SDK refuses Intel collateral past its signed `nextUpdate`. Within that window, a revocation or advisory Intel issued after the cached copy is not seen.
- **Duplicate messages and double-counted usage.** Whoever terminates TLS can hold a request and deliver it later. A held Turn can then run twice (the SDK resends it after the channel reports it lost), and a Turn delivered while the answer said `busy` or `too_large` is resent by the End User under a new message. The cost is a duplicated message and its usage counted twice; no Client Tool handler runs twice.
- **Late configuration writes.** A held request is still accepted while its channel is younger than 30 minutes. A held Assistant `PUT` delivered late overwrites a newer one: the last write wins, and there are no versions to compare.
- **Client Tool results refused.** When a held copy of a Turn arrives late, its tool calls are stored and never run; the End User's next message closes them as `cancelled`. A handler the browser was already running (an End User confirming a card, for example) still finishes its work once, but the service refuses its result and the model is told `cancelled`. The handler is not run again.
- **Database deletion and rollback.** The database operator can delete rows, change the ones in the clear, or put back an older copy of any of them, also under a running Turn. The seal proves a record came from the enclave, not that it is the latest one. So whoever runs the database can:
  - keep Conversations past their retention, or have them deleted early, by changing their clear timestamps;
  - bring back Conversations that retention or erasure deleted, from an older copy;
  - bring back an older Assistant configuration, or a revoked API key, a removed passkey or a replaced enrollment or recovery key, which then works again for whoever kept its secret or private key, or holds the passkey;
  - cause a message to be resent under a new ID, with its usage counted twice.

  None of this reveals content to the database operator. Rotating the enrollment key after a theft therefore does not protect against someone who both kept the stolen private key and can restore the old row.
- **A second instance.** Deploys keep one instance, but the hosting provider can start a second instance of an allowed image. Requests answered by the other instance do not see the running Turn, so a Turn can show as ended or be resent, and the one-Turn-at-a-time limit does not hold across instances. Same cost as above.
- **Deploy pause.** A deploy stops the service for about two and a half minutes. A new request fails `channelFailed` (the React status `unavailable`) and the next request tries again. A Turn whose answer was streaming when the service stopped ends `responseLost`; the SDK then reads the Conversation's history instead of resending, so the message is not sent twice. The new pins are published two minutes before the new image answers, but the pins store propagates in about a minute and that margin is not a guarantee: a browser that still reads the old pins after the new image answers stops with `attestation_failed` until the page is reloaded.
- **Configuration-mediated disclosure.** See [Who can read an End User's history](#who-can-read-an-end-users-history).
