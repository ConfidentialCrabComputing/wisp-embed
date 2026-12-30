# Browser Key proof, v1

How a browser without an Organization backend proves its Browser Key to the Embed enclave, and how a browser of a `browserKey` Assistant proves it beside its backend's token. The decisions are [ADR 0006](../adr/0006-browser-key-proof-bound-to-the-channel.md) and [ADR 0007](../adr/0007-history-bound-to-the-backend-end-user-and-the-browser-key.md). The channel is [encrypted-channel.md](./encrypted-channel.md), whose notation this document uses.

Test vectors: [`browser-key-vectors.json`](./browser-key-vectors.json), checked by [`browser-key-vectors.mjs`](./browser-key-vectors.mjs) (`node docs/spec/browser-key-vectors.mjs`) and regenerated with `--write`. WebCrypto computes every value and node:crypto checks it. ECDSA signatures are randomized, so the vectors give signatures that MUST verify, not signatures an implementation must reproduce.

## 1. Key

- ECDSA on P-256 with SHA-256, generated with WebCrypto, the private key non-extractable (`extractable: false`).
- The public key is the 65-byte uncompressed point `0x04 ‖ X ‖ Y`. A compressed point is refused.
- A signature is the 64-byte IEEE P1363 `r ‖ s` that WebCrypto produces. DER is refused.
- The SDK keeps the key pair, as `CryptoKey` objects, in the IndexedDB database `wisp-embed` of the page's origin, opened at its current version, object store `browserKeys` (created by an upgrade to the next version when missing), under the key `serviceOrigin ‖ " " ‖ lowercase(assistantID)`, followed by `" scope " ‖ base64url(SHA-256(UTF-8(scope)))`, base64url without padding, when the page gives a local scope (`browserKeyScope`): the scope `0xaaaa` gives `" scope UuTY3G6Smt7qmbIn8ZA8Zi1wlFEt2QApyjUyfnEyCiY"`. An empty scope is refused, so that it is never taken for no scope, and so is a scope with a lone UTF-16 surrogate, since UTF-8 turns every lone surrogate into U+FFFD and cannot keep such scopes apart. A scope selects one of several keys of the same browser profile, for example one per wallet of a dapp. It stays in the page: the SDK never sends it, in a header, a URL or a body, and IndexedDB keeps only its digest. The digest has no salt, so anyone with the browser profile who knows a scope, such as a public wallet address, can tell whether it was used there. It is not authentication: any script of the origin, and anyone with the browser profile, can select any scope. A record is used only when its private key is a non-extractable ECDSA P-256 key for `sign` and its public key an extractable one for `verify`; another record counts as no key.
- With no usable record, the SDK makes a key and keeps it in one readwrite transaction, with strict durability, that reads the record again and writes only when it is still not usable, then uses the record that transaction leaves. A failure of IndexedDB, or an open or a transaction with no answer within 5 seconds, gives a key for the whole visit. A transaction past the wait is aborted; one already committing ends, and its result is ignored. The visit keeps its key, and a keep never replaces a usable stored key. A page where IndexedDB is missing or cannot be read also uses a key for the visit. The client reports such a key once through `onBrowserKeyStorageUnavailable`, and the next page load tries the store again.

## 2. Proof

```
lengthPrefixed(f1, f2, ...) = u32(len(f1)) ‖ f1 ‖ u32(len(f2)) ‖ f2 ‖ ...
message = lengthPrefixed(utf8("wisp-embed/browser-key/v1/proof"), utf8(purpose), channel_id, utf8(lowercase(assistantID)))
header  = b64u(publicKey) ‖ "." ‖ b64u(ECDSA-P256-SHA256(privateKey, message))
```

- `purpose` is `sessionToken` on the mint and `request` on every other request.
- `channel_id` is the 16 bytes of the channel the request is sealed on.
- The header travels inside the seal as `x-wisp-browser-key`.

The header is exactly 174 characters (87, the dot, 86), and the enclave checks that length before it splits or decodes anything. It refuses a header that is not exactly two canonical base64url parts, a public key that is not 65 bytes, starts with another byte or is not on the curve, a signature that is not 64 bytes, and a signature that does not verify for the purpose, the channel the frame came on and the Assistant of the path.

## 3. Mint

```
POST /v1/assistants/{assistantID}/browser-session-tokens
content-type: application/json
x-wisp-browser-key: <proof, purpose sessionToken>

{}
```

| Check, in this order | Answer |
|---|---|
| Body other than `{}` | 400 `invalidRequest` |
| Assistant ID that is not a UUID | 404 `assistantNotFound` |
| No channel | 401 `unauthenticated` |
| A refusal of the rows "Unknown Assistant", "Assistant in `endUser` mode", "`publicAccess` off" or, for this `Origin` only, "`Origin` present and not in `allowedOrigins`" below, given within the last minute and not forgotten since by a replace or delete of the Assistant on this instance | The same answer |
| The Assistant's issuance bucket is already empty, checked without taking a token | 429 `sessionTokensBusy`, `Retry-After` in seconds |
| The channel's bucket (1 a second, burst 5) or the route's bucket (100 a second, burst 200) is empty | 429 `sessionTokensBusy`, `Retry-After` in seconds |
| No proof or a proof that fails section 2 | 401 `unauthenticated` |
| Unknown Assistant | 404 `assistantNotFound` |
| Assistant in `endUser` or `browserKey` mode | 409 `sessionTokenRequired` |
| Organization pending approval | 403 `organizationPendingApproval` |
| `publicAccess` off | 403 `publicAccessOff` |
| `Origin` present and not in `allowedOrigins` | 403 `originNotAllowed` |
| The Assistant's issuance bucket is empty when the mint takes its token | 429 `sessionTokensBusy`, `Retry-After` in seconds |

Otherwise 201 `{token, expiresAt, expiresIn}`: a Session Token of 15 minutes whose claims are the Organization, the Assistant, the End User ID of section 4, `browserKey` (the public key in base64url) and no Prompt Variables. A mint is safe to repeat; the SDK sends it once more after `requestRejected`.

## 4. End User ID

```
endUserID = "bk_" ‖ b64u(SHA-256(lengthPrefixed(utf8("wisp-embed/browser-key/v1/end-user"), utf8(lowercase(organizationID)), utf8(lowercase(assistantID)), publicKey)))
```

## 5. Requests

A request whose Session Token carries `browserKey` is admitted only when:

- the Assistant of the path is in `noBackend` mode, with `publicAccess` on for a route that starts new work (see below), and
- its `x-wisp-browser-key` proof, purpose `request`, verifies for the channel the frame came on and the Assistant of the path, and its public key equals `browserKey`.

The proof is checked before the Assistant is read. Otherwise 401 `unauthenticated`, except that a proven request gets 403 `organizationPendingApproval` when the Organization is not approved, then 403 `publicAccessOff` when the Assistant's `publicAccess` is off and the route starts new work. A `noBackend` Assistant refuses a token without `browserKey` the same way. Such a token needs no usage group, even when the Organization requires one. The chunks, the stop and the event stream of a realtime dictation, which run without the database, refuse it.

While `publicAccess` is off, the routes that start new work refuse the token with 403 `publicAccessOff`: a Turn (tool results included), a Contextual Update, a document upload, a dictation and the start of a realtime dictation. The routes that start no paid work still admit it: the Conversation list, a Conversation read and its images, a Conversation delete, a document delete, the cancel of a running Turn, the capabilities and the end of a realtime dictation. A suspended Assistant mints no token (section 3), so these routes work only until the token the client already holds expires, at most 15 minutes after the suspension.

The client signs once per channel and purpose, and binds each send to its channel: a request resent on a new channel (section 8.2 of the channel) carries a proof for that channel. Receiving a token does not open a new channel.

## 6. A backend's token on a `browserKey` Assistant

The backend's Session Token route mints for a `browserKey` Assistant as for an `endUser` one, with the same request and answer. Its sealed claims add `keyBound: true`, which the backend never sees. The client is created with `getSessionToken` and `browserKey: true`: it keeps its key as in section 1, never mints through section 3, and sends the proof of section 2, purpose `request`, on every request.

A request with a `keyBound` token is admitted only when:

- the Assistant of the path is in `browserKey` mode, and
- its `x-wisp-browser-key` proof, purpose `request`, verifies for the channel the frame came on and the Assistant of the path. Any key is accepted: the key selects the history, it does not authenticate the End User.

The proof is checked before the Assistant is read. A request without the header gets 401 with the body `{"error":"browserKeyRequired","message":…}`, the message telling an integration to create its client with `getSessionToken` and `browserKey: true`. A header that does not verify gets 401 `unauthenticated`. A `browserKey` Assistant refuses a token without `keyBound` with 401 `unauthenticated` too, and the public mint route refuses to mint for it. The realtime dictation routes, which run without the database, check the same proof.

The enclave keeps the history of the End User and the key apart from every other key's:

```
storageKey(label)  = HKDF-SHA256(rootKey, salt = utf8("wisp-embed/storage-keys/v1"), info = lengthPrefixed(utf8(label)), 32)
browserKeyDigest   = HMAC-SHA256(storageKey("wisp-embed/browser-key-digest/v1"), lengthPrefixed(utf8(organizationID), utf8(assistantID), endUserHash, utf8(b64u(publicKey))))
holderHash         = SHA-256(utf8("wisp-embed/conversation-holder/v1") ‖ endUserHash ‖ browserKeyDigest)
```

`endUserHash` is the keyed hash of the End User ID that every mode stores. A Conversation stores `browser_key_digest`, and PostgreSQL derives `holder_hash` from it with the same bytes. A Conversation with no digest, of an `endUser` or `noBackend` Assistant, has `holderHash = endUserHash`. Every read and write of a Conversation, its entries, Contextual Updates, images, documents, Client Tool rounds, running Turn and realtime dictation is scoped by `holderHash`. A Conversation of another key answers as absent, 404 `conversationNotFound`, and so does a Conversation ID that another key of the same End User already holds. The associated data of every sealed record of a Conversation names `holderHash` where it named `endUserHash`, so a record moved to another key's Conversation fails its check, and a record without a key keeps its bytes.

Usage, the daily and concurrency limits, the unsent documents and the dictation place still count by `endUserHash`, across keys. The backend's metadata search and erasure routes and Retention act on every key of the End User.

