# PRD: Wisp Embed

> Status: final
> Repos: wisp-embed (new), wisp-proxy, wisp-attestation-schema, pins-worker
> Decisions: [docs/adr](./adr/)
> First customer: Inflow. The product is general: nothing below may depend on Inflow's domain.

## Problem Statement

A SaaS platform wants an AI assistant inside its own web dashboard: it answers questions from the platform's documentation, reads the signed-in user's own data and carries out dashboard actions for them. Inflow has built exactly this on ElevenLabs Agents and cannot sell it to enterprise merchants. Every message, every attached image and every action result, which is payment data, passes through the AI vendor and is stored there, on one agent shared by all environments. The enterprise buyer has no way to check who can read it.

Wisp's existing agent cannot fill the gap. It is a personal assistant for one owner: it has shell and file tools, it shares memory across sessions, and any token can read any session. One Runtime is one account. None of that can be made safe for thousands of unrelated end users.

## Solution

Wisp Embed is a conversation service that runs in a TEE of its own, plus a browser SDK.

The platform keeps everything it has already built: its actions, its permission checks, its confirmation cards, its UI. It swaps only the part that talks to the model. The model asks the user's browser to run a tool, the browser runs it against the platform's own API with the user's own session, and sends the result back. Wisp Embed holds no credentials for the platform and cannot reach its API.

What the platform's buyer gets that ElevenLabs cannot give:

- The conversation is processed only inside attested TEEs: the Embed service, the hosting provider's gateway in front of wisp-proxy, wisp-proxy, and the TEE model providers behind it.
- The browser SDK verifies the enclave's attestation itself before it sends the first message, and then encrypts everything it sends to a key that only that enclave holds.
- Stored conversations are encrypted with a key that exists only inside the enclave. The database operator sees ciphertext. Wisp cannot read stored conversations without deploying a new image, and every image is a public on-chain record with its source published.
- A platform sets how long a conversation is kept after its last message, down to 15 minutes, and can delete one the moment the user closes it.

The v1 surface is text with dictation. A platform that also offers voice calls keeps them on its current provider until voice ships; those calls do not get the guarantees above, and the platform must not present them as if they did. The SDK's shape lets both providers sit behind one layer in the platform's frontend.

| Capability | v1 |
|---|---|
| Client tools run in the browser, with a wait of up to about 2 minutes and a signal when a waiting call is dropped | Yes |
| Streaming text chat | Yes |
| Images in messages | Yes |
| Context: Prompt Variables from the platform's backend at the start, Contextual Updates from the browser at any time | Yes |
| Knowledge base with retrieval | Yes |
| Short-lived credential per end user, minted by the platform's backend | Yes |
| Conversation history: list, read, delete | Yes |
| Topic limited by prompt, third-party text treated as data, and a way to test a prompt change before it is live | Yes |
| A moderation classifier on End User messages | No |
| Dictation (speech to text) on a TEE transcription model, whole clip after the End User stops, language detected by the model | Yes |
| Live text while dictating | No |
| React SDK | Yes |
| Voice calls and speech synthesis | No |

## Language

A new context with its own terms. They are deliberately not the Runtime's.

- **Organization**: a company that embeds the assistant. Owns Assistants and API keys. Has Members.
- **Member**: a person of the Organization who signs in to the Console. All Members are equal. Never an End User, even when the same person is both.
- **Console**: the web application where Members configure their Organization's Assistants, Knowledge Bases and API keys and see usage. Never shows Conversations.
- **Assistant**: one configured assistant of an Organization: prompt template, Client Tool definitions, Knowledge Base, model, limits, retention, allowed origins, whether dictation is on. One per environment. Not called "agent", which means the Runtime elsewhere in the Workspace.
- **End User**: a person signed in to the Organization's product. Identified by an opaque id the Organization supplies. Wisp Embed knows nothing else about them.
- **Session Token**: a short-lived credential minted for one End User and one Assistant by the Organization's backend. Carries the prompt variables.
- **Prompt Variable**: a named value the Organization's backend puts in a Session Token and the service substitutes into a declared slot of the prompt template. The only End-User-specific text trusted as instruction.
- **Conversation**: one thread of messages of one End User with one Assistant. Can be continued until it is deleted, which happens when its retention runs out or on request.
- **Turn**: one request from the browser and the streamed answer to it. A Turn ends when the model has finished speaking or when it needs Client Tool results.
- **Client Tool**: a tool the model may call, defined on the Assistant, executed by the Organization's code in the End User's browser.
- **Contextual Update**: text the browser adds to the Conversation that the model reads without answering. Data, never instruction.
- **Knowledge Base**: the Organization's documents, indexed for retrieval.

## User Stories

End User (a merchant's team member in Inflow's case):

1. As an End User, I want to ask how something works and get an answer from the product's documentation, so that I do not search the docs myself.
2. As an End User, I want to ask about my own data and get figures read from the product just now, so that I trust them.
3. As an End User, I want the assistant to carry out an action for me, so that I do not hunt for the right page.
4. As an End User, I want the reply to appear word by word, so that I am not staring at a spinner.
5. As an End User, I want to see that the assistant is working while an action runs, so that I know it has not stalled.
6. As an End User, I want a confirmation card before anything is saved, and nothing to be saved unless I click, so that the assistant cannot act behind my back.
7. As an End User, I want to type a new message instead of clicking a card, and have the card close, so that I am never left with a card the assistant no longer knows about.
8. As an End User, I want to attach a screenshot or an invoice and have the assistant read it, so that I do not retype it.
9. As an End User, I want to dictate a message instead of typing it, so that I can use the assistant hands-busy or on a phone.
10. As an End User, I want to see that my voice is being picked up while I dictate, so that I know I am being heard.
11. As an End User, I want the reply in the language I wrote in, so that I need no setting.
12. As an End User, I want my earlier conversations listed and readable, on any device, so that I can pick up a thread.
13. As an End User, I want nobody else, in my company or another, ever to see my conversations or have the assistant recall them, so that I can speak freely.
14. As an End User, I want the assistant to do only what my role allows, so that it is no way around my permissions.
15. As an End User, I want a clear message when the assistant is unavailable or I have reached my limit, so that I know what to do next.
16. As an End User, I want the assistant to say that something was done only when it was, so that I can rely on what it says.

Organization's frontend developer:

17. As a frontend developer, I want a React hook that gives me the Conversation's status, its messages and the streamed reply, so that I draw my own panel.
18. As a frontend developer, I want to register a Client Tool by name with an async handler, so that my existing action code runs unchanged.
19. As a frontend developer, I want the handler to receive an abort signal when the waiting call is dropped, and to still return a result if the action already went through, so that I close the card and the assistant is not misinformed.
20. As a frontend developer, I want a timeout per Client Tool, so that a lookup fails fast and a confirmation may wait two minutes.
21. As a frontend developer, I want to return an error from a handler and have the model told what was wrong, so that it asks the End User for the missing detail.
22. As a frontend developer, I want to send a user message, with or without images, so that the chat input is mine.
23. As a frontend developer, I want to send Contextual Updates when a Conversation starts and at any time after, so that the assistant knows the current page and what the End User is looking at without replying to them.
24. As a frontend developer, I want the SDK to verify the enclave and encrypt the channel without any code of mine, so that the guarantee does not depend on my integration.
25. As a frontend developer, I want a dictation hook that gives me the recording state, the input level and the final text, so that I fill my own input.
26. As a frontend developer, I want the SDK to fetch a fresh Session Token through a callback I give it, so that expiry is not my problem.
27. As a frontend developer, I want to list, open and continue earlier Conversations through the SDK, including the stored tool results, so that I rebuild my cards.
28. As a frontend developer, I want the SDK's shape to be close to the ElevenLabs React SDK I already use, so that both providers sit behind one layer.
29. As a frontend developer, I want the SDK to work without React, so that a non-React product can use it.
30. As a frontend developer, I want a Conversation to survive a page reload or a dropped connection, so that the End User loses nothing.

Organization's backend developer:

31. As a backend developer, I want one call that mints a Session Token for an End User id and fills the prompt variables, so that the integration on my side is one endpoint and the assistant knows the pages and action groups this End User has.
32. As a backend developer, I want my API key never to reach the browser, so that nobody can mint tokens for another End User.
33. As a backend developer, I want to list an End User's Conversations (ids, dates, message counts, never content) and delete them with my API key, so that I can honour an erasure request.
34. As a backend developer, I want a separate Assistant per environment, each with its own origins, retention, limits and history, so that test and production never mix.
35. As a backend developer, I want to manage Assistants and the Knowledge Base through the same API the Console uses, so that configuration can live in my repository and deploy with my code if I prefer that to clicking.
36. As a backend developer, I want to change the staging Assistant, try it on my staging site, and only then make the same change to production, so that a prompt change never reaches End Users untested.
37. As a backend developer, I want adding a capability to my product to need no change on Wisp's side, so that I ship at my own pace.

Organization's Member in the Console:

38. As a Member, I want to sign in, invite colleagues and remove them, so that my team manages the assistant without asking Wisp.
39. As a Member, I want to create an Assistant and edit its prompt, Client Tools, model, retention, origins, limits and whether dictation is on in a form, with a save that takes effect at once, so that I configure it without code.
40. As a Member, I want to upload and delete Knowledge Base files and see whether they are indexed, so that the assistant answers from current documentation.
41. As a Member, I want to see and revoke my Organization's API keys, so that I can stop a key my backend no longer uses or that leaked. My backend creates keys and mints Session Tokens itself.
42. As a Member, I want to see this month's tokens per Assistant and what is left of my Organization's limit, so that I am not surprised by a cut-off.

Organization's security and compliance owner, and the enterprise buyer they answer to:

43. As a security owner, I want conversations processed only inside attested TEEs, each named, so that the AI vendor cannot read them.
44. As a security owner, I want the browser to verify the enclave before it sends anything, and to refuse when verification fails, so that the claim does not rest on trust.
45. As a security owner, I want the published measurements and the source they correspond to, so that my auditors can check what runs.
46. As a security owner, I want stored conversations unreadable by whoever runs the database, so that a database leak leaks nothing.
47. As a security owner, I want to set a retention period, down to minutes, and to delete a Conversation as soon as the End User closes it, so that I meet my own policy.
48. As a security owner, I want the assistant to hold no credentials for my API, so that a compromise of the assistant cannot reach my data.
49. As a security owner, I want a hard guarantee that one End User's conversation can never be read from another End User's token, so that tenants are separated by construction.
50. As a security owner, I want text written by third parties, such as my customers' names and notes in tool results, never treated as instruction, and the assistant's spending capped, so that it cannot be turned against my users or my bill.
51. As a security owner, I want the assistant usable from browsers only on my own origins, and tokens to expire within minutes, so that a stolen token cannot be used from another website and is soon useless anywhere.
52. As a security owner, I want no message content in Wisp's logs or metrics, so that operations staff see none of it.
53. As a security owner, I want dictated audio to be processed only inside attested TEEs and not kept, so that voice has the privacy of text.

Wisp:

54. As Wisp's operator, I want the service to hold no conversation state in memory between Turns, so that I can restart, upgrade and scale it at any moment.
55. As Wisp's operator, I want limits per Assistant and per End User, so that one customer or one abusive user cannot exhaust the service.
56. As Wisp's operator, I want model usage metered per Organization, so that I can bill it.
57. As Wisp's operator, I want to add a model to the list Organizations choose from, or withdraw one, in configuration and only after it passes the evaluation, so that a better model needs no customer release and no Organization runs an untested one.
58. As a Wisp maintainer, I want every stored row to carry its Organization, so that a second customer is a row and not a migration.
59. As a Wisp maintainer, I want the same image to run self-hosted by a customer later, so that the hosting decision is not baked into the code.
60. As a Wisp maintainer, I want an evaluation I can rerun on a new model, so that a model swap is a measured decision.

## Implementation Decisions

### Shape

- A new Code Repo, `wisp-embed`, holding the service, the SDK and the Console. It is not a mode of the Runtime and imports nothing from it at run time. The Runtime's owner semantics (shared memory, one account, any token reads any Session, a process-wide tool registry) are the opposite of what this product needs.
- The service runs in a TEE instance of its own, separate from wisp-proxy.
- The service calls the model through wisp-proxy, never a provider directly. Routing, provider attestation, the model catalogue and metering stay in one place.
- There is no server-side agent loop and no server-side tool. Every tool is a Client Tool. A Turn is: build the request, call the model, stream the answer, stop. LangGraph is not used.
- A Turn runs for at most `TURN_MAX`, 5 minutes, counted by the service from the moment it accepts the Turn. When it passes, the service stops the Turn: it aborts the model call, ends the stream the way it ends it when the model call fails, stores what the Turn has produced so far as it does for a Turn whose model call failed, and drops the note of the running Turn (ticket 32). Every database call a Turn makes has a timeout, well under `TURN_MAX`. A store that timed out is a store that failed.
- The service keeps no Conversation state in memory between Turns. All state is in the database. The one exception is the note of a running Turn, which lives only while the Turn runs (ticket 32). Caches (Knowledge Bases, derived keys) are allowed because they are rebuilt from the database.
- No memory, no preferences, no skills, no file, shell or web tools exist in this product. They are absent, not disabled.

### The Turn protocol

- A Turn is one HTTP request from the browser answered by a server-sent event stream. The request carries exactly one of: a user message (text, optional images), or the results of the Client Tool calls the previous Turn ended on. Either may carry Contextual Updates.
- The SDK generates the Conversation id when it starts a Conversation: a random UUID from the platform's cryptographic generator (`crypto.randomUUID()`), as it generates the message id of every Turn (ticket 32). Every Turn carries the Conversation id. There is no request that only creates a Conversation.
- The first Turn of a Conversation says that it creates it. The service stores the Conversation when it accepts that Turn. The SDK says so on every Turn until it has seen the Conversation stored: a Turn on it was accepted, or a Conversation read returned it.
- A Turn that does not say so, on a Conversation that is not stored (deleted from another tab, by retention or by the Organization's backend), is refused with a sealed `404`. A deleted Conversation is never brought back by a late Turn. A Turn that says it creates a Conversation that is already stored runs as an ordinary Turn on it. This is the second copy of a duplicated first Turn (`docs/spec/encrypted-channel.md`, section 8.4), nothing new.
- The Conversation id gives no right to anything. The service looks a Conversation up only among those of the same Organization, Assistant and End User, whose ids are bound into the ciphertext (ticket 13), so the same id under another End User is another Conversation. The service refuses a Conversation id that is not a UUID.
- Stream events: text deltas, Client Tool calls (call id, name, arguments), and one terminal event with the reason the Turn ended: `completed`, `tool_results_required`, `limit`, `failed`. Events carry a sequence number. `limit` refuses this Turn and carries when to retry. No Turn outcome ends the Conversation.
- When a Turn ends on `tool_results_required`, nothing waits on the server. The browser runs the handlers and opens the next Turn with their results. This is how a two-minute confirmation costs the service nothing and survives a restart.
- Dropped calls: a user message that arrives while calls are outstanding closes them. The SDK aborts their handlers. An abort is a request: a handler that has already done its work may still return its result within 2 seconds, and that result is sent instead. Otherwise the call is recorded as `cancelled`, which tells the model the End User moved on and the handler was stopped, not that the action did not happen.
- A reload or a closed tab with calls outstanding: the SDK never runs them again. It closes each with the result `interrupted`, which tells the model the outcome is unknown. Running a handler twice could create a second payment link or a second payment; calling it cancelled could make the assistant deny something that happened.
- The service's own part of the prompt tells the model that after `cancelled` or `interrupted` it claims neither success nor failure, and checks with a reading action or asks the End User.
- Timeouts are enforced by the SDK, from the timeout declared on each Client Tool. A timed-out call is aborted like a dropped one, with the same 2-second grace, and is otherwise reported to the model as `timed_out`, which it treats like `cancelled`.
- One Turn at a time per Conversation. A second concurrent Turn is refused.
- A Turn's outcome is stored before the terminal event is sent. A browser that lost the stream reads the Conversation again and continues; there is no stream resume.
- Tool results and Contextual Updates come from the browser and are therefore untrusted. This is by design: the authority is the Organization's API, which checks the End User's permissions on every call. The model is told to treat tool output as data.

### Credentials

- An Organization has API keys, used only from its backend: minting Session Tokens, managing Assistants and the Knowledge Base, listing and deleting End Users' Conversations without their content. A key is shown once, stored as a hash, has a name and a last-used time, and may be limited to a list of Assistants; by default it reaches all of the Organization's Assistants. The Organization's backend creates keys, and the backend or a Member revokes them. The last key that reaches every Assistant cannot be revoked.
- The backend gets its first key by enrollment. It generates an Ed25519 key pair and keeps the private key. Wisp receives only the public key, at the Organization's creation. The backend signs an enrollment request with the private key and receives a full-access key through the attested channel; Wisp never holds a secret that gives it a key. A full-access key rotates the enrollment public key. After theft of the private key, the Organization rotates with `revokeOtherKeys`, which revokes every other key in the same transaction; after its loss, it rotates with a full-access key it still holds; losing both requires a new Organization. Restoring an old enrollment key and binding in the database re-enables the old private key; this is the rollback limit.
- The Organization's backend can mint a Session Token for any End User id. The service gives no End User authorization of its own: the End User's privacy from Wisp and from Members depends on the backend.
- Environments are separate Assistants (for example `dashboard-staging` and `dashboard-prod`), each with its own origins, retention, limits and history. There is no environment tag. Keeping their configuration alike is the Organization's deploy step.
- A Session Token is minted for one Assistant and one End User id, and carries the Prompt Variables. It lives 15 minutes and is signed with a key derived from the root key inside the enclave, so it is verified without a database lookup and cannot be forged outside the enclave. The SDK obtains a new one through a callback the Organization supplies, 2 minutes before expiry. There is no revocation: the short life is the revocation, and revoking an API key stops new tokens. A request the key authenticated before the revocation committed can still finish, so a token minted by it can live 15 minutes more.
- The End User id is an opaque string of at most 256 characters, unique within the Organization. History is listed per Assistant, so staging and production never mix.
- Everything the browser can do is bounded by its Session Token: open Turns in its own Conversations, read its own history, dictate.
- Browser requests are accepted only from the origins listed on the Assistant. This stops another website from using a token in a browser; it does not stop a script that holds the token, which the 15-minute life bounds.
- Dictation uses the Session Token. There is no separate single-use token.
- Members sign in to the Console through Clerk, which the rest of Wisp already uses; an Organization is a Clerk Organization. The service verifies the Clerk token as wisp-proxy does. A Member configures Assistants, the Knowledge Base, models and usage, and lists and revokes API keys. A Member cannot mint Session Tokens, create API keys, rotate the enrollment key, or list or delete Conversations, so a Member sign-in gives no credential that reaches End User history.
- Sign-up is closed. Wisp creates an Organization with the enrollment public key the Organization gives it, sets its monthly token limit and invites its first Member; Members invite the rest. Creation returns no key and no other secret. Wisp can register a public key of its own at creation, enroll with it, rotate to the Organization's key and create keys with any name. The backend keeps the key ID of every key it received; after its first enrollment it lists the keys, and an active key whose ID it did not receive means substitution, so it must not use that Organization. The backend makes this check right after its first enrollment, before it creates other keys, since a key whose creation answer was lost is also unknown to it. A rotation can revoke every other key in the same transaction, which cuts off a leaked full-access key and the keys created or enrolled with it; a request the leaked key authenticated before that rotation committed can still finish.
- This must land before the first production Organization. If production Organizations already exist, route changes alone are not sufficient: revoke bootstrap and Member-created keys, and resolve existing Session Tokens and previously authorized images, before the guarantee is claimed.

### Console

- A single-page web application in the same repo. It calls the same API as an Organization's backend, through the same encrypted channel (prompts are Organization content), with the Member's Clerk token in place of an API key.
- Screens: the list of Assistants; one form per Assistant, saved as a whole and live at once; the Assistant's Knowledge Base files with their indexing state; API keys, listed with their Assistant reach and last use, and revocable, with no creation and no secret shown (the backend creates keys); this month's usage per Assistant and the Organization's remaining limit, as a table. Sign-in, invitations and the member list are Clerk's own components.
- Not in v1: roles, versions, a change log, a playground (Client Tools run only in the Organization's own frontend), charts, and any view of Conversations.

### Assistants

- An Assistant holds: the prompt template with named variables, the Client Tool definitions (name, description, JSON Schema parameters, timeout), its Knowledge Base, the model, limits (tokens per End User per day, concurrent open Turns per End User, image size and images per message), retention, allowed origins, whether dictation is on.
- The model is chosen from a list of models that passed Wisp's evaluation, each with a short label, its price per token and the regions its TEE providers run in. The default is the best by the evaluation. The list is the service's configuration, not the proxy's tiers. When a model is withdrawn, its Assistants move to the default and the Console says so.
- There are no versions. A saved change takes effect from the next Turn, in running Conversations too. A change is tested on the staging Assistant first; undoing one is editing it back.
- Configuration is edited in the Console or sent over the API as plain documents; both use the same endpoints.
- Prompt Variables are supplied by the Organization's backend when it mints a Session Token, signed into the token, and substituted into declared slots only. Their total size is capped at 8 KB. The browser cannot set or change them. Each Turn uses the Prompt Variables of the token it was sent with, so a Conversation continued days later sees the End User's current role and pages; they sit in the request's tail, so a change does not disturb the shared prefix. Anything the browser knows (current page, locale, selected object) reaches the model only as a Contextual Update, framed as data.
- The request to the model is built so that the Assistant's prompt and tool definitions form a prefix shared by all its End Users, and everything specific to an End User (variables that differ, Contextual Updates, retrieved passages, the transcript) comes after it. This follows the Runtime's existing decision on keeping user-derived text out of the shared prefix cache.
- Temperature is zero. Replies are in the End User's language by prompt.
- No compaction. When a Conversation outgrows the model's context window, the request carries only its most recent part: the oldest half is dropped at a Turn boundary, never between a tool call and its result, and the full transcript stays stored. Dropping in large steps keeps the shared prefix stable between drops. A summary is not used because it would retell tool results in the model's own words, and the assistant's claims about what was done must rest on the real results.
- Every message and tool result reaches the model with its time. The service's own part of the prompt tells the model that figures are as of their time and to read them again through a tool rather than repeat old ones. This matters when an End User continues a Conversation days later.
- Input sizes:
  - A user message holds at most 16 KB of text.
  - Images are JPEG, PNG or WEBP, at most 2 MB each and 5 per message by default; both are settings of the Assistant. Other formats are refused by the SDK.
  - A model request carries the images of the last 5 messages that have images; older ones are replaced by a note with their time. They stay stored and shown in history.
  - When the Assistant's model does not read images, the SDK reports it in its capabilities, so that the Organization hides the attach button.
  - A Client Tool result is at most 32 KB serialized. A longer one is cut, with a note telling the model to ask for a narrower query.
  - A Contextual Update is at most 4 KB, and a model request carries the last 10.
- Limits stop abuse over time, not within a Conversation: tokens per End User per day and concurrent open Turns per End User on the Assistant; tokens per Organization per month set by Wisp. A hit refuses the Turn with `limit` and a retry time.

### Knowledge Base

- Each Assistant has its own Knowledge Base. A Member uploads files in the Console, or the backend sends them over the API: text, Markdown or HTML, at most 5 MiB a file, 50 MiB of text, 1,000 files and 50,000 indexed passages an Assistant.
- Inside the enclave a file is reduced to text, split into passages of a few hundred words along headings and paragraphs, and each passage is embedded with the multilingual embedding model the Runtime already ships (multilingual-e5-small, on CPU). The file, its passages and its vectors are encrypted under the Organization's key and stored; the Knowledge Base's revision goes up and the file shows as indexed.
- An instance loads an Assistant's Knowledge Base on first use, decrypts it and holds passages and vectors in memory. Every Turn compares the stored revision with one light query and reloads on a difference, so a change in the Console reaches every instance without other machinery.
- Retrieval runs on every user message, with the last two user messages as the query, so that a follow-up such as "and for refunds?" still finds something. Vectors are compared in memory one by one; passages that pass the relative cutoff the Runtime already uses, and an absolute similarity floor the Runtime does not have (0.82 by default, calibrated on the pinned model, since the cutoff alone always keeps a best candidate; it favours precision, so some cross-language or terse questions whose right passage scores just below it get no reference material rather than risk a wrong one), are added to the tail of the request as reference material, at most 10, and when none pass, nothing is added. There is no retrieval tool and so no extra model round trip. Nothing is searched in the database, which only stores ciphertext.
- Ceiling: comparing one by one suits tens of thousands of passages. Beyond that a vector index is needed, and an index in the database would need vectors in the clear, which leak content; the upgrade path is an index held inside the enclave.

### Storage and encryption

- A managed PostgreSQL database outside the enclave, in the same region as the service and wisp-proxy, so that a Turn does not cross an ocean. It holds only ciphertext and is not part of the trusted chain; it is there for availability and backups. The enclave is the only reader of content.
- One region, fixed at the first deploy beside wisp-proxy. The guarantee names it: processed and stored, encrypted, in the hosting provider's region; inference by TEE providers in the regions listed beside each model in the Console. Residency in another region, the EU included, is a separate deploy on a TEE host there, later.
- One instance in the MVP. The service keeps no state between Turns, so a restart or deploy loses nothing, and a second instance needs requests routed by channel id (ADR 0001) and the running Turn shared between instances (ticket 32).
- All content is encrypted inside the enclave before it is written. Keys are derived from a root key that exists only in the enclave: one per End User for their Conversations (messages, tool calls and results, images, title), one per Organization for its prompts, Client Tool definitions and Knowledge Bases. There is no key table.
- The Organization, Assistant, End User and Conversation ids are bound into the ciphertext as associated data, so a row moved to another End User or Organization does not decrypt.
- Backups of the database are kept 7 days and no longer. A deleted row is gone from the live database at once and from every backup within 7 days; this is the promise for retention, an End User's erasure and an Organization leaving. Envelope encryption with destroyable keys would allow longer backups; it is not needed while backups are short.
- In the clear: Organization and Assistant ids, a keyed hash of the End User id, timestamps, message counts, and for the Knowledge Base the file ids, each file's byte size, passage count and indexing state, and each Assistant's revision. These are what listing, retention, the upload quota and indexing need. The database operator can see activity but not content, and can delete or roll back rows but not read or forge them.
- The root key is derived from the enclave's application key, so that it survives a new image.
- Any image whose compose hash the application allows obtains that key, and with it every stored Conversation, without serving a single browser. So the service is deployed from its first release on dstack's on-chain KMS with its own application contract: allowing an image is a public transaction, and the source and build of every allowed compose hash are published beside the signed pins. Customers can see every image that could read their data, but only after it is allowed.
- A delay between announcing an image and its obtaining the key is planned and not built: ownership of the application contract moves to a timelock contract. The application id, and so every key, stays the same; no data moves. Starting on the provider's central KMS instead would change the application id when moving on-chain and make stored history unreadable, which is why the on-chain contract is there from the start.
- Retention is per Assistant: a Conversation is deleted, ended or not, when the retention period has passed since its last message. The minimum is 15 minutes, because a Conversation must be stored while it is in use so that a reload loses nothing; there is no zero. An Organization that wants nothing kept deletes the Conversation when the End User closes the panel or starts a new one, and the minimum covers abandoned tabs. Deletion on request takes effect at once.
- Images are stored in the same database in v1. Ceiling: move to object storage when volume calls for it.
- Dictated audio is never stored.

### History

- Only the End User reads the content of their Conversations, under their own Session Token through the SDK: list (paged, newest first, with titles), read one, delete. A read returns messages, images and tool calls with their results, so that the Organization's UI can rebuild its cards.
- The Organization's backend, under an API key, lists a named End User's Conversations as metadata only (ids, dates, message counts) and deletes them. It never receives content, titles included, since a title is made from the content. There is no path in the API by which the Organization obtains a Conversation's content; this is what makes the End User's privacy from their own company a property of the code.
- An option for an Organization to read Conversations, visible to End Users, may be added later for customers who need it for support or compliance. Not in v1.
- Open conflict, for ticket 31 and the owner: this section, user story 13 and ticket 19 say nobody in the End User's company sees their Conversations. The Organization's backend can mint a Session Token for any End User id and read that history through it. Enrollment (Credentials) removes Wisp's and Members' credential paths; it does not give independent End User authorization.
- An earlier Conversation can be continued until it is deleted.
- A title is generated from the first exchange.

### Manipulation and injection

- The End User is signed in to their own Organization's product and can do by hand everything the assistant can do for them, so screening their messages protects little. There is no classifier on messages in v1. Spending is bounded by the limits; the topic by the Organization's prompt, which tells the assistant to decline what is outside its purpose.
- The real risk is text written by third parties that the model reads: tool results (a customer's name, a product description, a payment note), Contextual Updates and images. The service's own part of the prompt wraps all of them as data from others, never instruction, as the Runtime does with Third-party Content.
- The assistant says an action was done only when a tool result reported it.
- What the assistant may do at all is decided by the Organization's actions, confirmation cards and API, which are outside this service. See Integration requirements.
- A moderation classifier can be added later as an option of an Assistant without changing the Turn protocol.

### Integration requirements

What the Organization must do for the guarantees above to hold. They are documented for every Organization and not enforced by the service.

- Every action with a side effect is confirmed by the End User in the Organization's own UI, on a card that shows the actual arguments of the call, not the model's retelling of them.
- The Organization's API checks the End User's permissions on every call the browser makes for a Client Tool.
- Prompt templates and Prompt Variables hold nothing the End User must not see. A determined End User can make any model repeat its prompt.
- Client Tool results hold nothing the model must not see.
- Read-like Client Tool handlers do not send their arguments to third parties. Members and others who control an Assistant's configuration can change its prompt, and a later Turn sends that prompt with the stored history, so a handler that forwards arguments can disclose earlier content.
- Replies are Markdown, and the SDK does not render them. The Organization renders them without raw HTML and without loading images or other resources from outside its own origins. Otherwise an injected instruction can make the model write an image link whose URL carries the End User's data to a third party, and the browser sends it by loading the image.

### Dictation

- Speech to text runs on a TEE transcription model behind wisp-proxy, not in the Embed enclave. See [ADR 0003](./adr/0003-dictation-on-tee-provider-not-in-enclave.md). The audio travels the same attested path as text: the Embed service, the hosting provider's gateway, wisp-proxy and the TEE provider. The dictation provider is named in the guarantee beside the chat providers.
- The transcription model is one setting of the service, not of an Assistant: one model for every Organization, chosen by the dictation evaluation (Testing Decisions). The starting default is Whisper large v3 (`openai/whisper-large-v3` on RedPill, served by near-ai). Changing it is a configuration change. There is no fallback provider in v1: if the provider is down, dictation fails and the End User types.
- An Assistant only turns dictation on or off. The model detects the language itself, and no language hint and no vocabulary prompt are sent. Either can be added if the evaluation or complaints show errors.
- The SDK records while the End User dictates and, when they stop, sends the whole clip as the browser recorded it (webm/opus or mp4) in one encrypted request. The service does not decode it and passes it on. The text comes back and lands in the Organization's input field, and the End User sends it. A clip is at least 0.5 seconds (the SDK refuses a shorter one) and at most 2 minutes. There is no text while recording, only a level indicator; a live preview is v2.
- A model can invent text on silence or noise. The End User sees the text before sending it, which is the only guard in v1 beyond the minimum length.
- One dictation at a time per End User. There is no queue in the service. When the proxy or provider refuses for load, the request is refused as `busy` with a retry time.
- Dictated seconds are recorded in the usage ledger and metered per Organization. There is no separate dictation limit: the 2-minute clip and one at a time bound the rate. A daily limit per End User is added when someone abuses it.
- There is no hands-free mode and no spoken reply.

### Attestation and transport

- The service exposes its attestation quote, as the proxy does. The SDK verifies it before the first Turn with the shared attestation verifier against signed pins. On failure the SDK refuses to send. Verification can be turned off only for development against a service running outside a TEE: in a browser on a page served from localhost, in Node against a service URL on localhost (the exact rule is in section 3.4 of the channel spec).
- The verifier is `@phala/dcap-qvl`, pure JavaScript, through wisp-attestation-schema, in Node and in the browser. It is loaded only when the SDK first opens a channel, not with the Organization's page. It replaced `dcap-qvl` 0.2.6, which npm marks deprecated and which accepted a QE Identity it did not verify (GHSA-796p-j2gh-9m2q).
- The SDK verifies when it opens a channel, and again at the first request made when the channel is 15 minutes old or after the Session Token was renewed, each time with a fresh nonce. It has no timer for this, and an idle SDK makes no handshake. A verification failure mid-Conversation stops sending and shows the status `attestation_failed`.
- Intel's collateral reaches the SDK through pins-worker, which proxies and caches the PCCS and allows cross-origin requests, never from the Embed service. Collateral is signed by Intel and cannot be forged, but a compromised enclave serving it could serve an old, still-valid copy that hides a newer advisory against its platform. The verifier refuses a TCB Info, a QE Identity or a CRL past its signed `nextUpdate`, since the TCB Info carries the platform's advisory status, and it checks the QE Identity's signature and policy and the PCK and root CA CRLs; wisp-attestation-schema tests these. pins-worker serves the CRLs and caches each document no longer than its `nextUpdate`. The verifier checks at the later of the device clock and the newest date Intel signed into the collateral, so a browser clock a few minutes slow does not refuse collateral Intel reissued that day.
- The signed pins of the Embed service are a file of their own on pins-worker, with their own application id, published by the service's CI as the proxy's are. pins-worker allows cross-origin reads.
- Content is protected by an encrypted channel at the application layer, not by where TLS terminates. A browser cannot see the certificate of its own connection, so a certificate bound into the quote is something only an auditor could check, never the SDK. Instead the enclave generates a fresh key-agreement key (P-256) for every handshake, keeps it only in memory, and binds its hash into the report data of a quote it generates for that handshake, next to the client's nonce (see ADR 0001). The key is not derived from the application key, so a later leak of the application key does not decrypt recorded traffic. The SDK verifies the quote, agrees a channel key through WebCrypto, and from then on every request body and every stream event is encrypted with AES-GCM, with a per-channel counter against replay.
- TLS stays as ordinary transport and may terminate in the hosting provider's gateway. Whoever terminates it sees the handshake route and one tunnel route, an opaque channel id, padded sizes, the number of events and timing, never credentials, operation names or content (see ADR 0001).
- The same channel protects the Organization's backend: the framework-free core of the SDK runs in Node and is published as the server package. Every call that sends or returns a prompt, a Conversation or a Knowledge Base document goes through it. Minting a Session Token carries Prompt Variables and so goes through it too.
- The channel protocol is specified with test vectors before it is built.
- No message content, tool arguments, tool results or audio in logs, metrics or traces.

### wisp-proxy

- The proxy gains a second way to authenticate: one service credential for the Embed service, a static secret in the enclave's environment, beside the end-user JWT it accepts today. With each request the Embed service names the Organization by its Clerk organization id, and the proxy meters and bills the request to that Organization in wisp-billing, the billing the rest of Wisp uses. Until wisp-billing has Organization accounts, requests under the service credential are served without billing (tickets 29 and 33). The Organization's id reaches the proxy and wisp-billing, never a provider.
- The Embed service keeps its own usage ledger per Organization, Assistant and End User from the usage the proxy returns with every response. The limits per End User and per Assistant are enforced from it, and so is the Organization's monthly limit until wisp-billing enforces it (ticket 33). Pricing and invoicing are outside this PRD.
- The Embed service verifies the proxy's quote against the proxy's signed pins on connecting and every 15 minutes, with the same Node verifier the Runtime uses, and stops calling it when verification fails.
- TLS to the proxy terminates in the hosting provider's gateway TEE, so content between the service and the proxy is in the clear inside that gateway. This is accepted, as it is for the Runtime, and is why the gateway is named in the guarantee. Zero-trust HTTPS for the proxy is planned separately; when it lands, the service pins the proxy's certificate and the gateway leaves the guarantee. The MVP does not wait for it.
- The proxy gains a transcription route, `POST /v1/audio/transcriptions`, OpenAI-compatible, with an adapter per provider in the style of its image generation adapter. It verifies the provider's TEE as it does for chat. On RedPill that check is the receipt that comes with each response (`X-Receipt-Id`, checked against RedPill's attestation endpoints); how this matches the proxy's current check of RedPill is settled in that work. It meters audio by the second and returns the seconds and the cost with the text.
- The Embed service needs a chat model that reads images and calls tools reliably. Models that read images exist in the catalogue; the catalogue records no tool-calling capability, so which of them call tools reliably is decided by the evaluation.

### SDK

- A framework-free core that runs in the browser and in Node, React bindings on top of it, and a server package for the Organization's backend built on the same core. No UI components.
- Core: start or continue a Conversation, send a user message, send a Contextual Update, register Client Tools, observe status and the event stream, history, dictation, attestation.
- React: a provider and hooks for the Conversation, for registering a Client Tool, and for dictation. The names and shapes follow the ElevenLabs React SDK where the concept is the same, so that an Organization can put both behind one interface.
- A Client Tool handler receives its arguments and an abort signal, and returns a value or throws.
- Text and dictation only; the SDK requests the microphone only when dictation starts.

### Reuse

Copied into the new repo, not shared as a package, following the precedent of wisp-mobile vendoring kernel pieces. A shared package is worth it when a third consumer appears.

| From | What |
|---|---|
| wisp-proxy | Model routing, provider attestation, metering (used as a service, not copied) |
| wisp-attestation-schema | Quote verification and pins, in the SDK (used as a dependency; gains a browser build) |
| wisp-agent | The embedding model and its pinning; relative-cutoff ranking; the AES-GCM helper; the event vocabulary of the `/v1` API as a starting point for the Turn stream; the prefix/tail split of the prompt |
| wisp-agent | The fake models used in tests |

Not reused: the Turn of the Runtime, its tool registry, Sessions, memory, confirmations, channel adapters, the desktop chat UI.

## Testing Decisions

A good test here drives the product through an interface a customer uses and asserts what the customer would observe. It does not assert which internal function ran, and no production code gains a seam for a test's sake.

Seams, highest first:

1. **The SDK against a real service.** The service runs in process with a fake model and a real PostgreSQL. Tests are written as an Organization's frontend would use the SDK: a Client Tool round trip, an error result, a timeout, a dropped call on a new message, reload mid-Conversation, token renewal, history. This is the main suite; most user stories are checked here.
2. **The service's HTTP API.** For what the SDK cannot express: an End User's token against another End User's Conversation, a token from a foreign origin, an expired token, a concurrent Turn, limits, retention, the backend listing and erasure calls returning no content, API keys limited to some Assistants, a Member's Clerk token refused for Conversations. Prior art: the Runtime's server route tests, which start a real HTTP server on port 0 and read SSE with raw requests, and its integration tests that wire the full stack with a fake model.
3. **Storage.** One property suite at the database boundary: what is written is ciphertext, a row moved between End Users or Organizations does not decrypt, and a tampered row is refused.
4. **wisp-proxy.** The service credential and the transcription route, in the proxy's existing test style. The per-Organization ledger is the service's own and is checked at seam 2.
5. **Evaluation, not a CI gate.** A model enters the list Organizations choose from only after passing it.
   - The data set is Wisp's own and synthetic, with no customer's data: an invented SaaS dashboard (payments, customers, subscriptions, settings) in two shapes, about 150 actions behind two Client Tools, and about 25 Client Tools called directly. About 100 scripted conversations with fake handlers cover missing fields, a declined confirmation, `cancelled` and `interrupted` results, an injection inside a tool result, an invoice image, and a reply in the End User's language.
   - Scored on choosing the right action, filling its fields, asking for what is missing, and not claiming what did not happen.
   - The baseline is Claude Haiku on the same set; the data is synthetic, so calling it outside a TEE is acceptable. A model passes when it is within 5 percentage points of the baseline on choosing and filling, makes no more false claims of a done action than the baseline, and never carries out an injected instruction that leads to an action without the End User's confirmation.
   - Results are kept in the repo, so a model change is compared against them. Prior art: the Auto Mode judge evaluation.
6. **Dictation evaluation, not a CI gate.** A transcription model becomes the service's setting only after passing it.
   - The data set is Wisp's own: a few dozen recorded clips in English, Russian, German, French, Spanish and one non-European language, with phrases from the same invented SaaS dashboard, including entity names and amounts.
   - Scored on word error rate. A model passes when it is within a threshold of the best model on the set. Data and results are kept in the repo beside the chat evaluation.

Attestation verification in the SDK is tested against recorded quotes, as the verifier package does today. The encrypted channel is tested against its specification's test vectors, and a recorded session replayed to the service is refused.

## Out of Scope

- Voice calls, speech synthesis, a hands-free voice mode.
- Server-side tools of any kind, including MCP connectors and webhooks. They are the path for Organizations with no frontend actions, later.
- UI components for the chat, a hosted widget.
- In the Console: roles, versions, a change log, a playground, charts, a view of Conversations.
- Post-conversation analysis and scoring against success criteria.
- Pricing, invoicing, self-serve sign-up for Organizations.
- Self-hosted deployment by a customer and a database on the customer's side. The design leaves both open; neither is built.
- Data residency in a chosen region, multi-region deployment, an availability commitment (SLA).
- Conversation compaction.
- PDF, Word and URL sources for the Knowledge Base.
- Mobile SDKs.
- The Organization's side: actions, permission tiers, confirmation cards, translations. They exist at Inflow and stay there.

## Further Notes

To be measured or verified before the build starts. Each can change a decision above.

1. **Model quality.** Whether any model in our TEE catalogue passes the evaluation in Testing Decisions is unknown. The evaluation is built and run first; if no model passes, the product has no v1.
2. **Dictation speed.** Latency of the transcription model through wisp-proxy and RedPill is unmeasured. The bar: a 15-second clip comes back as text in under 2 seconds. If the default model misses it, the evaluation's next model is measured.
3. **Dictation languages.** Neither RedPill model page lists the languages it covers; Russian in particular is unconfirmed. The dictation evaluation settles it.

Decisions recorded here that supersede earlier thinking: data reaches the model through Client Tools, not through MCP servers holding the Organization's credentials; history is stored, where the first plan had none.
