---
description: "What Wisp Embed guarantees about an End User's Conversations, who can see what, how to check it, and where it stops."
sidebar_label: "The guarantee"
---

# The Wisp Embed guarantee

What Wisp Embed guarantees about an End User's Conversations, who can see what, how to check it, and where it stops. Written for an Organization's security owner. The short version in plain words is the [security overview](security.md). Integration requirements are in [integration-requirements.md](integration-requirements.md); the integration itself is in [quick-start.md](quick-start.md).

## In one paragraph

A Conversation is processed inside TEEs (machines whose code is measured and signed by the CPU): the Embed service, the gateway of its hosting provider in front of wisp-proxy, wisp-proxy, and the model and dictation providers behind it. The browser checks the Embed service's measurement before it sends anything, the Embed service makes no model call without a passed check of wisp-proxy's measurement, renewed every 15 minutes (a check is trusted for at most 16, while the next one runs), and wisp-proxy checks the dictation provider's on every clip. For realtime dictation, which an Organization turns on per Assistant, wisp-proxy checks Tinfoil's router, not the model enclave behind it. **For chat, the verified chain ends at wisp-proxy**: that the model providers run in a TEE is their own claim, which nobody in the chain checks yet. Everything an End User writes is encrypted inside the Embed service before it is stored, with keys that exist only inside it. Nothing in logs carries content. Three powers stay that the code does not remove, and all three are named below: the Organization's own backend can act as any of its End Users, whoever holds the enrollment private key or one of the Organization's passkeys can activate API keys and approve Members, and whoever can change an Assistant's configuration can steer later answers over earlier history. The [access mode](#access-modes) of an Assistant narrows the first power: in `browserKey` mode the backend cannot open a history created in another browser, and in `noBackend` mode no backend takes part and the Browser Key of each browser holds its history.

## Who processes a Conversation

| Step | What it is | Runs on | Sees content | Checked by | Region |
|---|---|---|---|---|---|
| End User's browser | The Organization's page with the Wisp SDK | The End User's device | Yes | — | — |
| TLS terminators in front of Embed | Cloudflare (`api.embed.usewisp.io`), then Phala Cloud's gateway | Cloudflare; Phala gateway TEE | **No**: only the metadata listed under [What travels outside the seal](#what-travels-outside-the-seal) | — | Not relevant: no content |
| Embed service | This repository's service, on its own on-chain application (`0x5e4bd8991Dcd8598c16510AaaAF77822D05915B5`) | Phala Cloud node `prod9`, Intel TDX, dstack 0.6.5 | Yes, in enclave memory | The browser SDK, on every channel | Not published: Phala names the node, not its location (deployment record of issue #44, 2026-11-26) |
| Phala gateway in front of wisp-proxy | TLS between Embed and wisp-proxy ends here | Phala gateway TEE | **Yes**, in the clear inside that TEE | Attested as part of Phala's platform, not by Embed | Not published: the gateway serves node `prod9`, whose location Phala does not name (deployment record of issue #44, 2026-11-26) |
| wisp-proxy | Wisp's model router (application `366d10efa0f7d2af57676742b79af3c069d730c9`) | Phala Cloud node `prod9`, Intel TDX | Yes | The Embed service, every 15 minutes | Not published (same record) |
| Chat model providers | Tinfoil and RedPill for `deepseek-v4-1-flash`; RedPill for every other model in the catalogue | The provider's TEE | Yes | **Nobody yet**: wisp-proxy does not verify chat providers | Not published (RedPill: [source](https://cloud.phala.network/cases/redpill); Tinfoil: [source](https://tinfoil.sh/security-and-privacy-faq); both retrieved 2026-11-16) |
| Clip dictation provider | Whisper large v3 (`openai/whisper-large-v3`) on RedPill | RedPill's TEE | Yes (the audio and the transcript) | wisp-proxy, by RedPill's per-response attestation receipt | Not published (same RedPill source, retrieved 2026-11-16) |
| Realtime dictation provider | Voxtral Mini 4B Realtime (`voxtral-mini-4b-realtime`) on Tinfoil, only for Assistants with realtime dictation on | Tinfoil's router TEE, then Tinfoil's model enclave | Yes (the audio and the text) | Tinfoil's router (`tinfoilsh/confidential-model-router`): wisp-proxy, on each stream. The model enclave behind the router: **nobody in this chain** | Not published (same Tinfoil source, retrieved 2026-11-16) |

- **Regions.** No provider in this chain publishes the region of its TEE machines, and Wisp does not infer one from a host name. The Embed service and wisp-proxy run on the same Phala node. When a provider publishes its region, the model catalogue (`packages/service/catalogue.json`, fields `region`, `regionSource`, `regionRetrievedAt`) and this page are updated; `GET /v1/models` returns each model's provider and region pairs, `null` for unpublished.
- **One region.** The service runs in one region beside wisp-proxy, with no choice of residency. Residency elsewhere, the EU included, would be a separate deployment.
- **The model list is fixed by the deployed image.** Production reads the catalogue bundled in the image; nothing outside the measured configuration can change it. Each Assistant names one model of that catalogue. A Turn goes to that model's first provider, and moves to the next listed provider only when the first fails before answering.
- **Chat providers are not verified.** wisp-proxy verifies the clip transcription provider's TEE on every request and refuses the transcript when the check fails. For realtime dictation it verifies Tinfoil's router when it opens each stream; that the router sends the audio to a model enclave is Tinfoil's own claim. For chat it calls the provider's ordinary endpoint; that the provider runs the model in a TEE is the provider's own claim, not something Wisp checks today. This is open work in wisp-proxy.

## Trust boundaries

1. **Browser to Embed.** Every request travels in an encrypted channel set up with the Embed service itself, not with whoever terminates TLS. For each channel the service generates a fresh key and proves in a TDX quote that this key lives in an enclave running the measured image. The SDK checks the quote (Intel's signatures and revocation lists, collateral fetched from Wisp's PCCS proxy, never from the service) and the measured identity (MRTD, compose hash, application ID, image digest) against the **Embed pins**, a file signed with Wisp's Embed pins key. Only then does it send. It checks again on the first request once a channel is 15 minutes old or after a Session Token renewal. The Organization's backend uses the same channel through the server package.
2. **Embed to wisp-proxy.** The Embed service fetches wisp-proxy's quote with a fresh nonce on start and every 15 minutes, and checks it against **wisp-proxy's pins**, signed with a separate key whose public half is part of Embed's measured configuration. Pins older than 30 days are refused, and so are pins with a lower version than the one built into the Embed release or than the highest seen since the service started; that last mark is kept in memory, so a restart forgets it. A failed check closes the gate: Turns end `modelUnavailable` and no content leaves until a check passes. A realtime dictation already running goes on only while no check has refused wisp-proxy and its last passed check is less than about 16 minutes old; the service reads that state every 250 ms and before it forwards audio, commits or accepts the final text, and otherwise ends the dictation (`proxyDistrusted`).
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
- **Cipher.** AES-256-GCM with a random 12-byte nonce. Each record's associated data binds its purpose and owners: Organization, Assistant, End User hash, Conversation, and the record's position. For a Conversation of an Assistant in `browserKey` mode, the End User hash is replaced by the holder, derived from the End User hash and the Browser Key digest of the `conversations` table, so a record moved to the Conversation of another Browser Key does not decrypt either. A row moved to another End User, Organization or position does not decrypt, and the service answers `storedDataIntegrity` instead of falling back to anything.
- **End User IDs** are never stored. The database holds an HMAC of (Organization ID, End User ID) under a key derived from the root key, so the same End User ID in two Organizations gives unrelated values. For an Assistant in `noBackend` mode, the service derives the End User ID from the Browser Key's public key (`bk_…`), and the database holds only its HMAC, the same way. **Usage group IDs** are stored the same way, under a key of their own, so a group hash never equals an End User hash.

### What is stored, and what is in the clear

Sealed (encrypted as above): message text, images, the text read from attached documents with each document's description (name, type, size, page count, character count, whether it was readable), tool calls and results, failure details, Conversation titles, Contextual Updates, the whole Assistant document (name, prompt, Client Tool definitions, model, limits, retention, allowed origins, access mode, public access switch, dictation and realtime dictation switches), Organization and API key names, the Member who requested a key, the Clerk user IDs of the approved Members, passkey names, and Knowledge Base files, passages and embeddings.

In the clear, because listing, limits, retention and billing need them:

| Table | Clear columns |
|---|---|
| `organizations` | Organization ID, monthly token limit, the default monthly token limit of usage groups and whether a usage group is required, creation time, approval time, linked Clerk organization ID, enrollment public key, recovery public key, the key ID of the first API key from `init`, whether the Organization started alone and whether a passkey alone proves its ownership, when it asked for a higher limit, an HMAC of the Clerk user ID of the person who started it alone; an HMAC binding for the Clerk link, the enrollment key and the recovery key |
| `api_keys` | Key ID, Organization ID, the Assistant IDs the key reaches, creation and last-use times, an HMAC verifier of the secret (none for a pending key), the expiry of a pending key, whether a sealed creator is present |
| `assistants` | Assistant ID, Organization ID (so each Organization's list of Assistants), creation and update times, Knowledge Base revision |
| `conversations` | Conversation ID, an internal key, Organization and Assistant IDs, End User hash, creation and last-message times, whether a document upload created it. For an Assistant in `browserKey` mode, a digest of the Browser Key's public key and the End User hash, keyed by the root key: the same digest on two Conversations shows that one browser created both for that End User, and no two End Users of one browser get the same digest. The holder hash, which PostgreSQL derives from that digest and the End User hash, and which equals the End User hash for a Conversation without a Browser Key |
| `conversation_entries`, `contextual_updates` | The Conversation's internal key, sequence number, Organization ID, creation time |
| `conversation_images` | The Conversation's internal key, the message's sequence number, the image's position in it, Organization ID |
| `conversation_documents` | The Conversation's internal key, document ID, Organization ID, state (`processing`, `ready` or `sent`), creation time, and once sent the message's sequence number and the document's position in it |
| `knowledge_files` | Organization, Assistant, file and upload IDs, byte size, indexing state, passage count, times |
| `usage_records` (the ledger) | Turn or dictation ID, kind (`turn`, `title`, `dictation`), attempt, Organization and Assistant IDs, End User hash, usage group hash, model ID, token counts and whether they are estimated, dictated seconds, time. A realtime dictation has one row for each clock hour in which the service reserved its audio, and a row can show 0 seconds; the row's ID is a keyed hash of a random key of that dictation and the hour, and its model ID (`voxtral-mini-4b-realtime`) shows that the row is a realtime dictation |
| `usage_group_limits` | Organization ID, usage group hash, monthly token limit |
| `usage_holds` | Turn ID, Organization and Assistant IDs, End User hash, usage group hash, reserved tokens, expiry |
| `attachment_usage` | Organization and Assistant IDs, UTC day, and the bytes of the document uploads and message images the Assistant took that day, only for an Assistant with a daily attachment budget (deleted after yesterday, see below) |
| `dictation_usage` | Organization and Assistant IDs, UTC day, an ID for each clip or realtime dictation (for a clip, the same ID as its row in `usage_records`, so it links to that row's End User hash), and the whole seconds of audio it held or used that day, only for an Assistant with a daily allowance of dictation seconds (deleted after yesterday, see below) |
| `approved_members` | Organization ID, an HMAC of the approved Member's Clerk user ID, creation time |
| `organization_passkeys` | Organization ID, credential ID, credential public key, transports, whether the passkey can be synced and whether it is, signature counter, creation and last-use times, an HMAC binding of the RP ID, Organization, credential ID and public key |
| `appearances` | Assistant and Organization IDs, last change time |
| `installations` | Installation, Organization and Assistant IDs, the origin of the panel, whether it is on, creation and last change times. The address of the site is sealed |
| `back_office_keys` | Key ID, Organization and Assistant IDs, public key, creation and last-use times, an HMAC binding of the key, its Organization and its Assistant |
| `house_styles` | Organization ID, last change time |
| `enrollment_requests` | Request nonce, Organization ID, time (pruned after 15 minutes) |

The length of every sealed record is visible too, so the rough size of each message, image, document text and file.

Never stored at all: End User IDs, usage group IDs, Session Tokens, Browser Keys (the private key never leaves the browser, and the service keeps no public key: in `browserKey` mode only the digest above, and in `noBackend` mode only the End User hash of the ID derived from the key), dictated audio and transcripts, the original bytes of attached documents, and channel keys. The text of a realtime dictation is kept in memory only, until the page reads its end or at most 10 minutes after it. Which Turn is running is kept in memory only, though a usage hold shows that a Turn of that End User was admitted and has not settled.

**The database operator** sees this metadata and its changes over time, but cannot read or forge content. The database is a managed PostgreSQL service in the same region as the Embed service, outside the TEE and not part of the trusted chain.

## Retention and erasure

- **Retention is per Assistant**, at least 15 minutes and never zero, at most about 10 years. A Conversation is deleted once that time has passed since its last message (End User message, tool result or stored answer), ended or not. Reading or listing a Conversation does not extend it. The sweep runs every minute and deletes it at the first sweep that succeeds after that time. A failure delays deletion until a later sweep succeeds: the database unreachable, a batch over its time limit, or an Assistant document that does not decrypt (reported as `storedDataIntegrity`). A shortened retention applies to existing Conversations at the next sweep. The minimum exists so a page reload loses nothing; an Organization that wants nothing kept deletes the Conversation when the End User closes the panel.
- **Attached documents.** Only the text read from a document is stored, sealed, in `conversation_documents`, never the original file. A document that no message took is deleted by the sweep 15 minutes after its upload, and so is a Conversation that an upload created and that holds no message and no document after 15 minutes. A sent document is deleted with its message's Conversation, by every path in this section.
- **The End User** deletes a Conversation at once through the SDK (`deleteConversation`).
- **The Organization's backend** finds a named End User's Conversations (IDs, dates and message counts only) and deletes some or all of them at once (`POST /v1/assistants/{assistantID}/end-user-conversations/search` and `/delete`, under an API key). In `browserKey` mode both cover the Conversations of every Browser Key of the End User. In `noBackend` mode both need the exact derived `bk_…` End User ID, which the SDK does not show. Deleting an Assistant deletes its Conversations and Knowledge Base files.
- **A lost Browser Key deletes nothing.** Cleared site data, another browser or a key that the browser dropped start an empty history. The old Conversations stay sealed until Retention or an erasure deletes them, and nobody can open them again with another key.
- **Backups** are kept 7 days and no longer: a deleted Conversation is gone from the live database at once and from every backup within 7 days.
- **Attachment budget.** `attachment_usage` keeps one row per Assistant and UTC day with a daily attachment budget. The sweep deletes the days before yesterday, so a row lives at most about two days, also after its Assistant is deleted.
- **Dictation allowance.** `dictation_usage` keeps one row per clip or realtime dictation and UTC day of an Assistant with a daily allowance of dictation seconds. The sweep deletes the days before yesterday, so a row lives at most about two days, also after its Assistant is deleted.
- **Kept after deletion:** the usage ledger rows (no content, no Conversation ID), for billing, and the attachment bytes and dictation seconds of an Assistant's last two days, until the sweep.

## Logs, metrics and traces

Each log line holds only a route class, an HTTP status, a duration and an outcome code from a fixed list, except the line of a document read below. The service writes one per request it answers, and the retention sweep, the wisp-proxy check and the Knowledge Base indexer write their own outcomes the same way; each document read writes which reader read it (a child process or the service), how long it waited for a reader and how long it took; the only other lines say that the service started listening, at which address and with how many document readers, or stayed silent during a deploy. It has no metrics or traces. No message, prompt, tool argument or result, audio, transcript, Session Token, API key, End User ID or usage group ID reaches any log, URL path or header outside the seal (credentials travel only in the sealed request); integration tests send marked messages, replies and prompts through successful and failed Turns, and check Session Tokens, End User IDs, usage group IDs, Prompt Variables, API keys and dictated audio the same way; they fail if a marker appears in any output.

## Access modes

Each Assistant has an access mode, set at creation and never changed. It decides who issues the Session Tokens and who holds a history. [Choose an access mode](static-sites.md#choose-an-access-mode) helps you choose.

| Mode | Who issues the Session Token | Who holds a Conversation | Prompt Variables and usage groups |
|---|---|---|---|
| `endUser`, the default | The Organization's backend, with an API key | The End User ID that the backend names | Supported |
| `browserKey` | The Organization's backend, with an API key | The End User ID that the backend names, and the Browser Key of the browser that created the Conversation | Supported. A required usage group still applies |
| `noBackend` | The page, through the public route, with its Browser Key | An End User ID that the service derives from the Browser Key | Neither |

- **`endUser`.** The history follows the End User ID, on every device. Whoever the backend names reads it.
- **`browserKey`.** A Conversation opens only for its End User in the browser that created it. A token that the backend mints for a known End User ID opens nothing created in another browser. The key proves a browser profile, not a person: whoever uses that profile while the backend signs them in as the End User reads its Conversations. Usage, limits, metadata search, erasure and Retention stay by End User, across keys. [One history per browser](session-tokens.md#one-history-per-browser) shows the integration.
- **`noBackend`.** No backend and no API key take part. The same Browser Key on the same Assistant is the same End User on every visit, and another key is another End User. Whoever uses the browser profile reads its Conversations. [The public Assistant](static-sites.md#the-public-assistant) shows the integration.

The Browser Key modes need protocol, sdk, react and server 0.5.0 or later. An older SDK on a `browserKey` Assistant gets 401 `browserKeyRequired`.

### The Browser Key

- **What it is.** The SDK makes a non-extractable P-256 signing key in the browser. Each request carries a signature of that key over the channel it travels on, the Assistant and a purpose, so in `noBackend` mode a Session Token copied from a page or a log is useless without the key. In `browserKey` mode the service accepts the proof of any key: a copied token opens no stored history, but until it expires, at most 15 minutes, it acts as its End User in new Conversations, with that End User's Prompt Variables and limits. The key proves possession of the key, not who the End User is: anyone can make keys.
- **Where it lives.** The SDK keeps the key in IndexedDB for the page's origin, the service and the Assistant, so the End User finds their Conversations again after a reload, in another tab and after a browser restart. **Every script of the page's origin can use the stored key, at any later time, and read that history**, the Conversations of earlier visits included. A page that runs third-party scripts gives them the End User's Conversations.
- **When storage refuses it.** When IndexedDB is missing, blocked, fails or does not answer within 5 seconds, the page uses a key in memory for the whole visit and reports it once through `onBrowserKeyStorageUnavailable`. The Conversations of that visit may not come back after a reload.
- **When the browser clears it.** The browser can clear or split the storage on its own, and each case starts a new history: Safari deletes it after seven days of browser use without a visit to the site, storage pressure can evict it, and a cross-site iframe gets separate storage for each top-level site. Cleared site data, another browser and another profile do the same. The old history is not deleted (see [Retention and erasure](#retention-and-erasure)).
- **The holder in sealed records.** In `browserKey` mode the associated data of every sealed record of a Conversation names its holder, derived from the End User hash and a digest of the Browser Key, so a record moved to the Conversation of another key does not decrypt. In `noBackend` mode the End User ID itself derives from the key, so the End User hash already names the key.
- **A local scope.** `browserKeyScope` selects one key for each local scope, such as one for each wallet of a dapp. The SDK never sends the scope; IndexedDB keeps its SHA-256 digest, without a salt, so anyone with the browser profile who knows a scope, such as a public wallet address, can tell whether it was used there. A scope is not authentication: any script of the origin, and anyone with the browser profile, can select any scope. [One history per wallet](static-sites.md#one-history-per-wallet) has the details.

### What an API key alone can do

No API key route returns content in any mode. What the key can do beyond that depends on the mode:

| Mode | What an API key alone can do |
|---|---|
| `endUser` | It mints a Session Token for any End User ID and reads that history through the SDK |
| `browserKey` | It mints a Session Token for any End User ID and can start a history with a key of its own, but that token opens nothing created in another browser. Its metadata search lists the IDs, dates and message counts of every key's Conversations, and its erasure deletes them |
| `noBackend` | The backend's Session Token route refuses the Assistant (409 `noBackendAssistant`). Metadata search and erasure need the exact derived `bk_…` End User ID, and no route lists the visitors of an Assistant |

### Public Assistants

An Assistant in `noBackend` mode answers any visitor of its allowed origins.

- **Allowed origins are not authentication.** Only an honest browser vouches for `Origin`. A script, a server or a modified browser sends any origin or none, and the service accepts a request without `Origin`. The list stops another website in an honest browser; it does not control spending. [What allowed origins do not stop](static-sites.md#what-allowed-origins-do-not-stop) has the details.
- **The Assistant caps bound the cost.** Anyone can make keys, and each key is a new End User with its own End User limits. So the Assistant-wide caps, which every visitor shares, bound the spending of a public Assistant: [Shared budgets](static-sites.md#shared-budgets).
- **The prompt and the Knowledge Base are public in practice.** Any visitor can make the model repeat its prompt and the passages that fit a question. Client Tools run with the rights of the page, which has no signed-in End User for an API to check.
- **Suspension.** Turning `publicAccess` off stops the mint and new paid work at the next request. A visitor who still holds a token can read and delete their Conversations and stop a running Turn until that token expires, at most 15 minutes later: [Suspend public access](static-sites.md#suspend-public-access).

## Who can read an End User's history

- **The End User**, through the SDK under a Session Token for their End User ID. In `browserKey` mode, only in the browser that created the Conversation. In `noBackend` mode, whoever holds the Browser Key: anyone who uses that browser profile.
- **The Organization's backend.** In `endUser` mode it issues the Session Tokens, so it can mint one for any End User ID and read that history through the SDK. An End User's privacy from their own company rests on the Organization's backend. In `browserKey` mode it can mint for any End User ID, but it cannot open a Conversation created in another browser. In `noBackend` mode no backend mints. An API key by itself lists Conversations as metadata only: no API key route returns content ([What an API key alone can do](#what-an-api-key-alone-can-do)).
- **Scripts on the page.** Any script on the page acts as the End User while it runs. In the Browser Key modes, every script of the page's origin can also use the stored key later and read the Conversations of earlier visits, in `browserKey` mode while the backend gives the page a Session Token for that End User.

Nobody else reads it. Wisp holds no credential that reads stored history, Members in the Console cannot mint Session Tokens for the Organization's Assistants or list Conversations, and the database holds ciphertext. A Member who knows a usage group ID can read that group's token counts and change its limit, but sees no End User and no Conversation.

## The Console Copilot

The Copilot in the Console is an Assistant of Wisp's own Organization. When a Member uses it, data of the Member's Organization moves into a Conversation of Wisp's Organization: what the Member writes, what the Copilot's tools read in the Member's browser (Assistant names, prompts, Client Tools and settings, API key names and dates, usage), and, while the Copilot is open, which page the Member has open (the ID of an Assistant whose editor is open). That Conversation goes to the model through wisp-proxy and is stored sealed, like any Conversation, for the Copilot's retention (one day).

- Wisp's Organization gets no credential to the Member's Organization. The tools run in the Member's browser with the Member's own rights, and each change waits for the Member's **Accept**.
- The service files each Member's Copilot Conversation under an End User ID that it computes from the Member's Organization and user, with a key derived from its root key. No Clerk ID reaches the Session Token, and no other Member reads that Conversation.
- A Member who does not open the Copilot sends nothing to it. While the Copilot is closed, the Console does not tell it which page is open.
- A Member's Copilot Conversations stay until the Copilot's retention removes them, also after the Member leaves the Organization.

## Dictation

Clip dictation, the default:

- The End User's clip (at most 2 minutes) goes in one encrypted request to the Embed service, which passes it to wisp-proxy and on to the dictation provider: the same attested path as text. Audio and transcripts are never stored or logged; the ledger records only the seconds.
- wisp-proxy verifies the dictation provider's TEE through a per-response attestation receipt and withholds the transcript when the check fails.
- There is no fallback provider: when the provider is down, dictation fails and the End User types.
- The transcript comes back to the page, not into the Conversation. It becomes Conversation content only when the End User sends it as a message. A model can invent text on silence or noise; showing the transcript before sending is the guard.

Realtime dictation, when the Organization turns it on for an Assistant and the page gives a measured language (English, Russian, German, French, Spanish or Japanese), enough room in the message and a browser that captures raw audio ([all the conditions](dictation.md#follow-the-text-live)):

- The audio goes in 200 ms chunks, each an encrypted request to the Embed service, which streams them to wisp-proxy and on to Tinfoil. The text comes back while the End User speaks. Audio and text are never stored or logged; the ledger records only the seconds.
- wisp-proxy verifies Tinfoil's router, not the model enclave behind it (see [Who processes a Conversation](#who-processes-a-conversation)).
- The language only chooses between realtime and clip dictation; the model does not receive it. Speech in another language can give wrong text.
- When Tinfoil is down or the service has no room for another realtime dictation, the SDK records a clip instead. Once the service has accepted a realtime dictation, there is no fallback: when it fails, the End User keeps the text received so far, marked as not confirmed, and dictates the rest again.
- The text comes back to the page, not into the Conversation, as for a clip.
- Partial text events show when the End User speaks and the rough size of the words to whoever terminates TLS (see [What travels outside the seal](#what-travels-outside-the-seal)).

**Voice features served by another provider are not covered.** A voice call, voice agent or speech feature that the Organization runs on any other provider does not go through this chain and gets none of these guarantees. Do not present it as if it did.

## Documents

- The End User's file goes in one encrypted request to the Embed service. The service reads its text inside the enclave and keeps only that text, sealed: a PDF or an Office file in a child process of its own, a text file in the service, since decoding text runs no parser. The original bytes stay in the memory of the service and of that process while the text is read, and are never stored or logged.
- The text goes to wisp-proxy and on to the model provider inside the End User's message, by the same path as the message text, with the same limits: for chat, the verified chain ends at wisp-proxy.
- The model reads the text as third-party content, framed and sanitized like every End User text.
- Hidden sheets, hidden slides and hidden text in the body of a Word file are read and sent like visible text.

## What travels outside the seal

Whoever terminates TLS in front of the Embed service (Cloudflare and Phala's gateway) sees: the two routes (`/v1/handshake` and `/v1/c/{channelID}`), a random channel ID, the handshake (public keys, nonce, quote), transport headers including `Origin`, which names the Organization's site, the client's IP address, padded request and event sizes, the number of events and their timing, and channel error codes. Size and timing still show the rough kind of a call. During a realtime dictation, the chunk requests show how long the End User dictates: one request for each 200 ms of audio, sent at that pace once the dictation runs, in bursts of up to 16 when the browser catches up after a start or a stall; a chunk with no answer is sent again. The partial text events (at most one every 50 ms) show when the End User speaks and pauses, and the rough size of the words. It never sees a credential, an Organization, Assistant, End User or Conversation ID, an operation name, a status inside the seal, or any content. This applies to the browser's and the backend's channel to Embed only; between Embed and wisp-proxy, Phala's gateway sees content (see [Who processes a Conversation](#who-processes-a-conversation)).

## Limits

These are accepted for this version.

- **Collateral freshness.** The SDK refuses Intel collateral past its signed `nextUpdate`. Within that window, a revocation or advisory Intel issued after the cached copy is not seen.
- **Deploy pause.** A deploy stops the service for about five minutes. A new request fails `channelFailed` (the React status `unavailable`) and the next request tries again. A Turn whose answer was streaming when the service stopped ends `responseLost`; the SDK then reads the Conversation's history instead of resending, so the message is not sent twice. The new pins are published at least two minutes before the new image answers, but the pins store propagates in about a minute and that margin is not a guarantee: a browser that still reads the old pins after the new image answers stops with `attestation_failed` until the page is reloaded.
- **Document readers.** Each PDF or Office document is read in a new child process with a 512 MB JavaScript heap, a 30-second deadline and, on Linux, a 768 MiB cap on its resident memory, past which it is stopped. A plain text file is decoded in the service, only up to the bytes of the 400,000 characters it keeps. The service reads as many PDF or Office documents at a time as its machine has CPUs but one, between 2 and 4, while their memory caps take at most half of its memory; on a machine with less than 3 GiB, the 2 readers take more. The readers are not shared fairly between Organizations beyond 6 PDF or Office documents of an Organization being read or waiting and the limits per End User (one PDF or Office document being read, two being read or waiting, 20 documents not yet sent).
- **Realtime dictation capacity.** Live realtime dictations and their kept texts get a quarter of the service's memory: the memory limit of its container when one is set, else the memory of the machine. One Organization gets at most an eighth of that quarter. A live dictation counts 1.7 MB at the largest room (16 KiB), so a machine of 8 GiB takes at most 1,263 live dictations, 157 per Organization; a start beyond that becomes a clip dictation. These are ceilings of memory, not measured concurrency: other limits of the service can bind first.
- **Configuration-mediated disclosure.** Each Turn sends the Assistant's current prompt with the Conversation's stored history, so whoever can change an Assistant's configuration can make the model repeat earlier content in later Turns, into the Organization's own Client Tool calls or rendered replies. The integration requirements close the paths that would send it to a third party.
