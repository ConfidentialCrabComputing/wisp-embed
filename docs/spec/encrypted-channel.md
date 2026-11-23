# Encrypted channel, protocol v1

The application-layer channel between the SDK core (browser or Node) and the Embed enclave. The decisions behind it are in [ADR 0001](../adr/0001-application-layer-channel-not-tls-binding.md); this document makes them byte-exact.

Test vectors: [`encrypted-channel-vectors.json`](./encrypted-channel-vectors.json), generated and checked by [`encrypted-channel-vectors.mjs`](./encrypted-channel-vectors.mjs) (`node docs/spec/encrypted-channel-vectors.mjs`). Reproducing every value in that file is necessary for conformance and not sufficient: the vectors check bytes. The behaviour this document requires (the replay window, the resend rule, a stream that breaks, the channel lifetime) is tested by each implementation's own tests, not by the vector script.

MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. Notation and primitives

- `‖` is concatenation. `u32(n)` is `n` as 4 bytes, big-endian. `utf8(s)` is the UTF-8 bytes of `s`.
- `b64u(x)` is base64url without padding (RFC 4648 §5). Every binary value in JSON, in a URL or in an SSE line uses it, except `quote` and `event_log`, which keep the encodings of the proxy's `/attestation`.
- A **public key** is always the 65-byte uncompressed P-256 point, `0x04 ‖ X ‖ Y`.

| Primitive | Use | WebCrypto | Node |
|---|---|---|---|
| ECDH on P-256 | key agreement | `generateKey`, `importKey('raw')`, `deriveBits` with `{name:'ECDH'}` | `crypto.subtle`, or `createECDH('prime256v1')` |
| HKDF-SHA-256 (RFC 5869) | key schedule | `deriveBits` with `{name:'HKDF'}` | `crypto.subtle`, or `hkdfSync` |
| AES-256-GCM, 12-byte nonce, 16-byte tag | sealing | `encrypt` / `decrypt` with `{name:'AES-GCM', tagLength:128}` | `crypto.subtle`, or `createCipheriv('aes-256-gcm')` |
| SHA-256 | key hash | `digest` | `crypto.subtle`, or `createHash` |
| Random bytes | nonce, channel id | `getRandomValues` | `crypto.getRandomValues` |

Nothing else is used. The vector script computes everything through `crypto.subtle` and cross-checks it against `node:crypto`.

Constants:

| Name | Value |
|---|---|
| `LABEL_KEY` | `utf8("wisp-embed/channel/v1/key")` |
| `LABEL_KDF` | `utf8("wisp-embed/channel/v1/kdf")` |
| `WINDOW` | 1024 |
| `REFRESH` | 900 s: a request made when the channel is this old opens a new channel first |
| `LIFETIME` | 1800 s: the enclave accepts no new request on a channel older than this |
| `RETRY_MAX` | 60 s: the longest wait the client takes from a `Retry-After` header (section 10) |
| `HANDSHAKE_WAIT` | 30 s: the longest time from sending the handshake request to having the Embed pins, and so also to having the handshake answer, and the longest time to the end of verification (section 3.4) |
| `KEEPALIVE` | 15 s: the longest silence the enclave leaves on an open response before it sends a comment line (section 7) |
| `IDLE_MAX` | 45 s: the longest silence the client accepts on an open response (section 7) |
| `COALESCE` | 50 ms |
| `MAX_REQUEST` | 2^25 bytes of padded plaintext (32 MiB) |
| `MAX_EVENT` | 2^20 bytes of padded plaintext (1 MiB) |

## 2. Routes

There are two public routes and no others.

| Route | Body | Response |
|---|---|---|
| `POST /v1/handshake` | JSON, in the clear (section 3) | JSON, in the clear |
| `POST /v1/c/{channelId}` | one sealed request frame (section 6) | a stream of sealed frames (section 7) |

`{channelId}` is `b64u(channel_id)`, 22 characters. Both routes answer CORS preflight for any origin and never use cookies or HTTP authentication.

The CORS response headers are these and no others:

| Header | On | Why |
|---|---|---|
| `Access-Control-Allow-Origin: *` | every response | Any origin may call; no credentials are involved. |
| `Access-Control-Expose-Headers: Retry-After` | every response that is not a preflight | `Retry-After` is not a CORS-safelisted response header; without this a browser SDK reads it as null. |
| `Access-Control-Allow-Methods: POST` | preflight | |
| `Access-Control-Allow-Headers: Content-Type` | preflight | |
| `Access-Control-Max-Age: 1800` | preflight | Both content types always trigger a preflight. 1800 equals `LIFETIME`; the tunnel URL does not live longer. |

"Every response" includes the channel errors of section 10. A `429` without these headers is unreadable to a browser SDK, which then sees a network error in place of `busy`.

## 3. Handshake

### 3.1 Request

The client generates, for this handshake only, 32 random bytes `nonce` and a P-256 key pair, and sends:

```
POST /v1/handshake
Content-Type: application/json

{"v":1,"nonce":"<b64u, 32 bytes>","client_key":"<b64u, 65 bytes>"}
```

The private key is created non-extractable (`extractable: false`) and never leaves the client.

### 3.2 Enclave

The enclave MUST, for every handshake:

1. Reject the request with `bad_handshake` unless `v` is 1, `nonce` is exactly 32 bytes and `client_key` is exactly 65 bytes starting with `0x04` and a valid point on P-256 (importing it checks the point, not the length or the first byte).
2. Generate a fresh P-256 key pair and 16 random bytes `channel_id`. The key is never derived from the application key and never reused.
3. Request a fresh quote whose report data is the 64 bytes of section 3.3.
4. Derive the channel keys (section 4), then drop every reference to the private key and overwrite the buffer that held the shared secret. Only the two channel keys, the channel id, the creation time and the replay window (section 8) are kept, in memory only.

```
200
Content-Type: application/json

{"v":1,
 "channel_id":"<b64u, 16 bytes>",
 "enclave_key":"<b64u, 65 bytes>",
 "quote":"<base64 TDX quote>",
 "event_log":"<base64 of the event log JSON>",
 "info":{"compose_hash":"<hex>","app_compose":"<string>"}}
```

`quote`, `event_log` and `info` have the meaning and encoding they have in the proxy's `/attestation` response. `info.tcb_info` is not sent: the verifier does not need it, and it was most of the 80 KB.

### 3.3 Report data

```
key_hash    = SHA-256(LABEL_KEY ‖ enclave_key)        32 bytes
report_data = key_hash ‖ nonce                         64 bytes
```

The nonce sits at bytes 32..63, where the proxy's quote has it, so the verifier's nonce check is shared. Bytes 0..31 are a hash here and a zero-padded address in a proxy quote, so one cannot pass for the other.

### 3.4 Client

Before deriving any key the client MUST check all of the following, and on any failure discard the handshake and send nothing:

1. The body parses as the JSON of section 3.2 with every field present, `v` is 1, `channel_id` is 16 bytes and `enclave_key` is exactly 65 bytes starting with `0x04` and a valid point on P-256.
2. The quote verifies against the Embed pins with the attestation verifier (Intel signature, TCB, RTMR3 replay, compose hash, pinned identity), with collateral that did not come from the Embed service. The client fetches the Embed pins from pins-worker again for every handshake, with the HTTP cache bypassed (`cache: 'no-store'` in `fetch`), uses them for that handshake only and never keeps them. Pins kept from an earlier handshake would fail the pinned identity of an enclave deployed since, which is a verification failure and stops the SDK instance for good (section 9). The collateral keeps the caching pins-worker gives it. The client starts the fetch of the Embed pins only after the handshake answer has arrived, and never before or alongside the handshake request: the pins it reads are then at least as new as the image that answered. The handshake answer here is a `200` answer that passed check 1: after any other answer there is no quote, and the client fetches no pins. The client notes the moment it sends the handshake request. When the Embed pins have not arrived within `HANDSHAKE_WAIT` of that moment, the client discards the handshake and does not verify it. This is a handshake that did not complete (section 9): the request ends as `channel_failed`, the instance is not stopped, and the next request makes a new handshake. The bound is on a handshake whose answer passed check 1. A `200` that fails check 1 is a verification failure as before (section 9), however late it arrives, and no pins are fetched for it. The client measures `HANDSHAKE_WAIT` with a clock that goes on counting while the device sleeps (the wall clock, `Date.now()` in a browser), and makes the comparison when the pins arrive. The client also stops waiting by a timer. When `HANDSHAKE_WAIT` has passed since the handshake request, the answer has passed check 1 and the Embed pins have not arrived, the client aborts the pins fetch and the collateral fetch and discards the handshake in the same way: `channel_failed`. The same timer bounds the handshake request itself: when `HANDSHAKE_WAIT` has passed since the handshake request and its answer has not been read in full, the client aborts the request. This is a handshake that did not complete (section 9): `channel_failed`, and no pins are fetched. Without this, a connection that goes silent would leave every request that waits for the channel waiting for ever. The timer bounds the rest of the attempt as well: when `HANDSHAKE_WAIT` has passed since the handshake request and check 2 has not finished, whatever it still waits for (the collateral, when the Embed pins did arrive in time, or the verifier itself), the client aborts what is in flight, ignores any result that comes later and discards the handshake in the same way: `channel_failed`. The timer does not count while the device sleeps, so the comparison on arrival against the wall clock stays, for that time. Whichever comes first ends the handshake. An answer that passes check 1 only after `HANDSHAKE_WAIT` has passed is discarded at once in the same way, and nothing is fetched for it. A wall clock set back during a handshake can let late pins through; the result is then a verification failure, which fails closed. The pins a client verifies with were then served at most `HANDSHAKE_WAIT` after the image produced its answer, so a deploy withdraws the old image's pins not sooner than `HANDSHAKE_WAIT` after that image stopped, and lets the new image answer only `PINS_MARGIN` after its pins were published (ticket 30). The margin is not a guarantee: pins-worker's store is eventually consistent and names no upper limit, so a client that still reads the old file after the new image answered fails check 2 and stops for good (section 9), until a new instance is created. This is accepted for v1. Whoever terminates TLS can hold every answer past the bound; that is `channel_failed` on every request, which the same party can already cause by dropping traffic. The pins fetch adds at most one round trip to pins-worker after the answer. When the collateral is fetched as well, the pins fetch adds no wait, because it runs beside the collateral fetch: the collateral is fetched after the answer, since it depends on the quote, and the two fetches can run side by side. The cost is that when pins-worker cannot be reached, the handshake and its quote are spent before the client finds out; that request ends as `channel_failed` as before (section 9), and the handshake route is rate-limited (section 10).
3. `report_data[32..64]` equals the `nonce` this client generated for this handshake.
4. `report_data[0..32]` equals `SHA-256(LABEL_KEY ‖ enclave_key)`. With verification on, the client does this check by passing that expected key hash to the attestation verifier, which compares it with `report_data[0..32]` itself, as it compares the nonce of check 3. The client then does not compare the bytes of either check on its own. It does so only with verification off (below).

A nonce is used for one handshake. A quote is never accepted for a nonce the client did not just generate, which is what makes it fresh; the client keeps no list of old nonces.

The handshake messages are not authenticated in themselves. Whoever alters `client_key`, `channel_id` or `enclave_key` in transit ends up with keys the client does not share (section 4 binds all three), and the first sealed frame fails. An altered `enclave_key` or `nonce` already fails check 3 or 4.

**Verification off:** for development against a service running outside a TEE, the client has a switch that turns verification off. With it the client skips check 2 only, so the attestation verifier is not called, and the client does checks 3 and 4 itself. It reads the 64 bytes of report data from the quote, at the offset the verifier reads them from (bytes 568..632 of the decoded version 4 TDX quote: a 48-byte header, then offset 520 of the TD report body), and compares bytes 32..64 with its nonce and bytes 0..32 with `SHA-256(LABEL_KEY ‖ enclave_key)`. A quote too short to hold them fails the handshake like any failed check. This code runs only with verification off. The handshake response has the same format in both cases, and a response without a quote is never accepted.

In this mode checks 3 and 4 prove only that the service builds its report data correctly. Nothing has checked who produced the quote, so they prove nothing about the service being an enclave or running the pinned code, and the channel carries no guarantee.

The client accepts the switch only in these places and MUST reject it anywhere else:

- **Browser:** the client reads `location.hostname` of its own document. The switch is accepted only when it is exactly `localhost`, `127.0.0.1` or `[::1]`.
- **Node:** the client parses the service URL it was given with the WHATWG URL parser (`new URL`) and reads its `hostname`. The switch is accepted only when it is exactly one of the same three. The port plays no part, and neither does anything before an `@`: `http://localhost@evil.example` has the `hostname` `evil.example`.

No other name counts, including a subdomain of `localhost` and any other loopback address. The switch is set only by the code that creates the SDK instance. It is never read from a URL, from storage or from a response of the service.

## 4. Key schedule

```
shared = ECDH(own private key, peer public key)        32 bytes, the X coordinate
okm    = HKDF-SHA-256(ikm  = shared,
                      salt = nonce,
                      info = LABEL_KDF ‖ channel_id ‖ client_key ‖ enclave_key,
                      L    = 64)
k_c2e  = okm[0..32]     AES-256-GCM key, client to enclave
k_e2c  = okm[32..64]    AES-256-GCM key, enclave to client
```

`info` is 25 + 16 + 65 + 65 = 171 bytes. Keys are imported non-extractable.

## 5. Sealing

### 5.1 Padding

Every plaintext is padded before it is sealed:

```
plaintext = u32(pad_len) ‖ payload ‖ pad_len zero bytes
```

- **Request:** `len(plaintext)` is the smallest power of two that is at least `4 + len(payload)` and at least 256.
- **Stream event:** `len(plaintext)` is the smallest multiple of 64 that is at least `4 + len(payload)`.

The padding is bad when the plaintext is shorter than 4 bytes or `pad_len > len(plaintext) - 4`. The enclave MUST reject a request frame with bad padding as `bad_frame` (section 8.1). The client has no way to answer with `bad_frame`, which is a channel error of the tunnel route: it MUST treat a stream frame with bad padding as a frame that does not open, which is `stream_broken` (section 7). Neither side inspects the padding bytes.

### 5.2 Nonce and AEAD

```
gcm_nonce = u32(0) ‖ u32(counter) ‖ u32(seq)            12 bytes
sealed    = AES-256-GCM(key, gcm_nonce, plaintext)      ciphertext ‖ 16-byte tag
```

There is no additional authenticated data: the channel id, both public keys and the direction are bound through the key, and the counter and sequence through the nonce.

- A request uses `k_c2e`, its own `counter` and `seq = 0`.
- Frame `seq` of the response to request `counter` uses `k_e2c`, that `counter` and `seq`.

A `(key, counter, seq)` triple is never used twice. The client MUST NOT send two different frames under one counter, and MUST open a new channel before its counter would pass 2^32 − 1.

## 6. Request

```
POST /v1/c/{channelId}
Content-Type: application/octet-stream

u32(counter) ‖ sealed
```

The payload inside the seal is an ordinary HTTP request for the enclave's normal router:

```
payload = u32(len(head)) ‖ head ‖ body
head    = utf8 of JSON {"method": "...", "path": "...", "headers": {"name": "value", ...}}
```

- `path` includes the query string. Header names are lower-case. `body` is the raw request body and may be empty or binary.
- Credentials of every kind (Session Token, API key, Clerk token) travel in `headers`, never outside the seal.
- The enclave gives the router the outer request's `Origin` as the request's origin and ignores an `origin` in `headers`. The origin check defends against other websites in an honest browser, and only the browser can vouch for it.
- A plaintext over `MAX_REQUEST` is refused with `too_large` before it is read.
- The HTTP body of a tunnel request is therefore at most `MAX_REQUEST + 20` = 33 554 452 bytes. The enclave checks a declared `Content-Length` at once, and in any case stops reading past the limit.

The first counter on a channel is 0. The client takes a new counter for every frame it seals, in increasing order; frames may arrive in any order.

## 7. Response

A request the enclave accepts is always answered with `200` and `Content-Type: text/event-stream`. The status of the inner request is inside the seal. Each sealed frame is one SSE event with a single `data` line:

```
data: <b64u(sealed)>\n\n
```

No `event`, `id` or `retry` field is used. The enclave sends the response headers as soon as it has accepted the request (section 8.1), before the router answers. While the response is open, the enclave MUST send an SSE comment line (`:\n\n`) whenever `KEEPALIVE` has passed since it last sent anything on that response, and MAY send one at any time. The client ignores comment lines, except that they count as bytes received. When the response headers have arrived and no byte of the response has arrived for `IDLE_MAX`, the client aborts the request; this is `stream_broken`. Without this, a connection that goes silent (a network that drops packets without closing) would leave a Turn waiting for ever. The bound starts with the response headers, not with the request: the client cannot see how much of a large request body has been sent. The client treats any other line as `stream_broken`, except the empty line that ends an event.

The payload inside each seal:

```
payload, seq = 0:  flags ‖ u32(len(head)) ‖ head ‖ body
payload, seq > 0:  flags ‖ body
head             = utf8 of JSON {"status": 200, "headers": {"name": "value", ...}}
flags            = 1 byte; bit 0 (0x01) is FIN; every other bit MUST be 0
```

- `seq` is not sent. The first frame is 0 and each next one is one more; the client opens frame *n* with `seq = n`. A lost, repeated or reordered frame therefore fails to open.
- The inner response body is the concatenation of every frame's `body`. The frame with FIN is the last, and only the last frame has FIN. Any response may take several frames, also one that is not an event stream (a body over `MAX_EVENT`, below); the client hands such a response to the caller only after its FIN frame.
- For a Turn the inner body is the Turn's own event stream (`content-type: text/event-stream` in `head`), and its terminal event is in the FIN frame.
- **Coalescing:** the enclave buffers the inner body and seals a frame when `COALESCE` has passed since the first buffered byte, or when the response ends. It never seals one frame per text delta.
- A plaintext is at most `MAX_EVENT`; a longer body is split over frames.
- The base64url value of one `data` line is therefore at most 1 398 123 characters (`MAX_EVENT + 16` bytes encoded). The client stops reading a line past the limit, an unfinished line included. The limit is per frame, not per response.

The client MUST treat each of these as the error `stream_broken` and discard everything after it: a line that is neither a `data` line, nor a comment, nor the empty line that ends an event, a `data` line over the limit, a frame that does not open, a flags byte with an unknown bit, a `head` that does not parse, a stream that ends before a FIN frame, and a response on which no byte arrived for `IDLE_MAX`. For a Turn's event stream, what the client received before the break stays valid. A response that is not an event stream is handed to the caller only after its FIN frame; if the stream breaks first, the caller gets `stream_broken` and no body. The enclave signals a failure of its own mid-response the same way, by ending the stream without FIN; application errors are ordinary sealed responses.

## 8. Counters and replay

### 8.1 Enclave

Per channel the enclave keeps `highest`, the highest counter accepted, and a bitmap of which of the `WINDOW` counters below it were accepted. For a frame with counter `c`:

1. If `c < highest − WINDOW`, reject with `counter_too_old`.
2. If `c == highest`, or `c` is in the window and already accepted, reject with `counter_replayed`.
3. Open the frame and check its padding (section 5.1) and its payload layout (section 6). If the frame does not open, or the padding or the layout is bad, reject with `bad_frame` and leave the window unchanged, so that a forged or malformed frame cannot burn a counter.
4. Check 1 and 2 again and record `c` as accepted, in one step with no other frame in between. Only then pass the request to the router.

A request is executed at most once per counter. On a fresh channel `highest` is unset and every counter is above it.

The enclave decides every channel error except `counter_replayed` before it records the counter, so the delivery of a frame it rejects with one of them did not execute the request. That says nothing about an earlier delivery under the same counter, which may have been accepted and executed (section 8.3). This describes an honest enclave: channel errors are unauthenticated (section 8.4).

### 8.2 Client

| What the client sees | Was the request executed? | What the client does |
|---|---|---|
| `counter_too_old` | Unknown | Idempotent method: seal again under a fresh counter and send. Any other method: do not resend. Report `request_rejected`. |
| `unknown_channel` | Unknown | Discard the channel if it is still the current one. Idempotent method: resend; the resend is sent like any next request, on the current channel, or on a new one when there is none. Any other method: do not resend, and make no handshake. Report `request_rejected`. |
| `bad_frame` | Unknown | Discard the channel if it is still the current one. Idempotent method: resend; the resend is sent like any next request, on the current channel, or on a new one when there is none. Any other method: do not resend, and make no handshake. Report `request_rejected`. |
| `counter_replayed` | A copy of this frame was accepted earlier | Do not resend. Report `response_lost`. |
| Connection lost, timeout, or any other error status (a `5xx`, a gateway's `403`), before any frame opened | Unknown | Do not resend. Report `response_lost`. |
| `busy` | No, for an honest enclave (section 8.1) | Do not resend. Report `busy` to the caller with the retry time from `Retry-After`, capped at `RETRY_MAX` (section 10), so the interface can say when to try again; with a missing or unparsable `Retry-After` the report carries no retry time. The SDK does not wait and sets no timer, except for a Conversation read that recovers a Turn ("Carrying on from a read", below). For `busy` on the handshake route see section 9. |
| `too_large` | No, for an honest enclave (section 8.1) | Do not resend. Report `too_large` to the caller. |
| `stream_broken` (section 7) before any frame opened, for example a `200` whose body is not an event stream (a captive portal's page) | Unknown | Do not resend. Report `stream_broken`. |
| `stream_broken` (section 7) after one frame opened | Yes | Do not resend. Report `stream_broken`. |

Once a request has been sent, the channel resends it by itself only when its inner `method` is idempotent: GET, HEAD, PUT or DELETE (RFC 9110, section 9.2.2). For any other method, `counter_too_old`, `unknown_channel` and `bad_frame` end the request with the error `request_rejected`, a code of its own, so that the caller can tell it from `response_lost`. The answer is "unknown" for these three codes because the enclave no longer remembers a counter below the window (section 8.3), and because all three are in the clear (section 8.4). After `unknown_channel` or `bad_frame` the client discards the channel if it is still the current one, whatever the method was, and makes no handshake at that moment. When there is no current channel, the new one is opened by the next request (section 9), whichever it is: the resend of an idempotent request, the Conversation read of the Turn rule below, or the caller's next request. No handshake is made for a request that is not resent. The inner API MUST keep to the rule this relies on: a GET, HEAD, PUT or DELETE route is safe to run twice.

Discarding a channel means that the client sends no new request on it. A request already sent on it finishes there, and the client keeps the channel's keys until the last such response has ended (section 9). `bad_frame` is in the clear and forgeable (section 8.4); without this, one forged `bad_frame` answered to any request would break a Turn stream that is running beside it.

The error discards the channel the request was sent on. If that channel is no longer the client's current one (another request already had it discarded, or it was renewed), nothing is discarded, and a resend is sent like any next request: on the current channel, or on a new one when there is none. Without this, a late `unknown_channel` for a request sent on the old channel would discard the fresh one and cost a second handshake and quote.

An idempotent request is sent at most three times in total, the first send included, then reported as `channel_failed`. The bound is one for the request, whichever of `counter_too_old`, `unknown_channel` and `bad_frame` answered each send. When the handshake that a resend needs does not complete, the request ends as `channel_failed` (section 9). No request is ever resent after a frame of its response has opened.

A Turn is not idempotent, and the SDK handles it above the channel. The Turn request carries a message id that the SDK generated, and the Conversation read returns it. The SDK also generates the Conversation id, and the first Turn of a Conversation says that it creates it (`docs/prd-wisp-embed.md`, "The Turn protocol").

- After `request_rejected` on the first send of a Turn the SDK reads the Conversation with a new request, which opens the new channel when the old one was discarded. That answer is sealed, so it comes from the enclave. If the read does not show the message id, the SDK sends the Turn again, once. If it shows it, the SDK carries on from what it read.
- After `response_lost` the SDK never resends a Turn. The request may still be on its way, so a read that does not show the message id proves nothing. The SDK reads the Conversation again and carries on from what is there.
- After `stream_broken` the SDK acts on a Turn as after `response_lost`, whether a frame had opened or not: it never resends, and reads the Conversation.

Carrying on from a read means the following. The Conversation read returns the message id of each stored Turn and the message id of the Turn that is running on the Conversation, when one is. A read shows a message id when the id is among the stored Turns or the read names it as the running Turn. The service notes a Turn as running before it stores the id (ticket 32), so for a moment a read only names the id: that id is shown and running, and the SDK waits. A Turn has ended when no instance is executing it any more: it ran to its end and its outcome is stored, or the enclave restarted mid-Turn and what is stored for it is partial or nothing, or the Turn stopped and its outcome could not be stored, and what is stored for it is partial or nothing, as after a restart. The client sees an ended Turn as one whose message id the read shows and does not name as running; another Turn running on the Conversation (one started from another tab of the same End User) does not change that. The service guarantees that a read of a Conversation that is still stored names as running every Turn the service is executing on it, from before the message id is stored until the Turn has ended (ticket 32). A read of a Conversation that is not stored, made while the service executes a Turn that says it creates that Conversation, is answered as a read of an empty Conversation that names that Turn as running, not with a `404`. This covers the moment before the Conversation is stored, and a Conversation deleted while that Turn runs. A Conversation deleted while a Turn that does not say so runs on it is unchanged: the read is a `404` and names no Turn. The guarantee does not cover the rows the read is built from: they come from the database, whose operator can delete them or roll them back (`docs/prd-wisp-embed.md`). The seal of the read proves the enclave answered, not that the rows are the latest.

- If the read shows the message id and the Turn has ended, the SDK shows what the Turn stored.
- If the read shows the message id and names it as the running Turn, the SDK reports the Turn as unfinished and reads the Conversation again every 2 seconds until a read no longer names its own message id as running, then shows what is stored. The SDK waits only while the running id is its own. A read of the wait that completes and no longer shows the message id at all (the rows of the Turn were deleted or rolled back in the database, section 8.4) ends the wait in the same way: the SDK shows what is stored. The service ends the wait; the client has no timeout for it. The service stops a Turn `TURN_MAX` (5 minutes) after it accepted it, and the store that follows has a timeout (ticket 32), so the wait is bounded by `TURN_MAX`, that store and one read.
- A read of the wait that does not complete ends the wait. The caller gets the error of that read. There are two exceptions, `busy` and `channel_failed`: they say nothing about the Turn, only that no read could be made at that moment, so the SDK reads again, not before the retry time the error carries (section 10, at most `RETRY_MAX` away), and stops reading when the Turn's lease has ended; the caller then gets the error that led to the recovery. `attestation_failed` ends the wait as before (section 9). Ending the wait on `busy` would report as failed a Turn that is still running and whose answer will be stored. This is also the end of the wait when the Conversation was deleted from another tab: the read is answered with a sealed error, which is a read that did not complete (below). A Turn that says it creates its Conversation is named as running until it ends, also on a deleted Conversation (above); the `404` that follows ends its wait as a read that no longer shows the message id (below), and there is nothing stored to show.
- After `response_lost` or `stream_broken`, the first read, the one the SDK makes right after the error, ends the recovery when it does not show the message id: the caller gets `response_lost` or `stream_broken`, the error that led to the read. The SDK does not resend and does not read again.
- The same when the first read does not complete: the caller gets the error that led to the read, not the error of the read. After `request_rejected` the bound below already says this. After `response_lost` or `stream_broken`, a first read that ends in `busy` or `channel_failed` is made again, as in the wait (above).
- The wait sends no Turn, so the bound below is unchanged.

The resend is bounded. Without the bound, whoever terminates TLS could answer `unknown_channel` to every copy, hold them all and deliver them one after another.

- A Turn is sent at most twice in total, both times with the same message id.
- The second send happens only after a Conversation read that completed, that is, a sealed answer that opened and is not an error of the service (the one exception is the `404` below), and that does not show that message id.
- A Conversation read whose sealed answer is an error of the service (a `404`, a `500`) did not complete. It allows no resend, and it does not end a wait as a read that shows no running Turn would: the rules for a read that did not complete apply.
- The one exception: for a Turn that says it creates its Conversation, a Conversation read answered with a sealed `404` is a read that completed and does not show the message id. The Conversation is not stored, and the service is not executing that Turn, or the read would have named it (above). After `request_rejected` it allows the one resend; after `response_lost` or `stream_broken` the caller gets that error, as for any first read that does not show the id. Any other sealed error (a `500`) is a read that did not complete, as before, and so is a `404` for a Turn that does not say it creates its Conversation.
- If the read does not complete, for whatever reason (`channel_failed` because the new handshake did not complete, `response_lost`, `stream_broken`, a sealed error of the service), the SDK does not resend. The caller gets `request_rejected` for the Turn. Unlike a recovery after `response_lost` or `stream_broken` (above), this read is not made again after `busy` or `channel_failed`: no lease is known to bound it.
- If the second send also ends in `request_rejected`, the caller gets `request_rejected`. There is no second read-and-resend.

### 8.3 Why two rejection codes

A counter older than the window says nothing about execution: the enclave no longer remembers whether it accepted that counter. The window sequence in section 12 shows it: counter 5 is accepted, and after counter 2000 the same counter gets `counter_too_old`. A duplicate is different: an honest client never reuses a counter, so a duplicate means some copy of the frame was already accepted, for instance after an intermediary retried the POST. The rejection therefore has two codes: after `counter_replayed` the client never resends, and after `counter_too_old` it resends an idempotent request only (section 8.2).

### 8.4 What the rejection does not guarantee

Channel errors are in the clear and unauthenticated. Whoever terminates TLS can deliver a request, drop its response and answer `counter_too_old`, `unknown_channel` or `bad_frame` in its place. This is why the channel resends only idempotent requests by itself (section 8.2). That party cannot read, change or forge a request, and cannot replay one by itself.

Three things remain that whoever terminates TLS can still do. All three are accepted for v1; the same party can already drop all traffic.

- **Duplicate a Turn through the resend.** Hold a Turn back, answer `unknown_channel` in its place, wait for the SDK to read the Conversation and resend, and then deliver the first copy, so the Turn runs twice. Whoever does this reads nothing and changes no request. The cost is a duplicated message and usage counted twice. No handler runs twice: the service runs no tool, and only the browser runs a handler, for the stream the SDK reads (`docs/prd-wisp-embed.md`, "The Turn protocol"). Nobody reads the stream of the copy that was held back, so its tool calls are stored and never run: they stay outstanding, the SDK never runs calls it finds outstanding (it closes them as `interrupted`), and the next user message closes them as `cancelled`. A copy delivered late arrives as a user message, so it closes the calls that are outstanding at that moment. A handler the browser is running then (an End User's confirmation) still does its work once, but the service refuses its result (ticket 14: results for calls that are not outstanding), and the model is told `cancelled`. A unique constraint on the message id in the Conversation store would close this case; v1 does not require it.
- **Duplicate a Turn through `busy` or `too_large`.** Deliver a Turn and answer `busy` or `too_large` in its place. The caller is told the Turn did not run, the End User sends the message again under a new message id, and it runs twice. This can be repeated on every attempt. The cost is the same as in the first case: whoever does this reads nothing and changes no request, and each duplicate means a duplicated message and usage counted twice. No handler runs twice here either: nobody reads the stream of the copy answered `busy` or `too_large`, so its tool calls are stored and never run, and the message the End User sends again closes the calls that are outstanding at that moment.
- **Deliver late.** Hold any request back and deliver it later, and so after requests the client sent after it, for as long as the channel is younger than `LIFETIME` and the counter is not below the window. A held PUT delivered late overwrites a newer one. The caller of a resent idempotent request is not told that a copy is still outstanding.

The database operator adds one case, accepted for v1 with the duplicates above. The rows a Conversation read is built from come from the database, and its operator can delete them or roll them back (`docs/prd-wisp-embed.md`), also under a running Turn. When the rows of the Conversation are gone, a read is answered with a sealed error and names no Turn, the wait of section 8.2 ends as after a read that did not complete, and the End User, who no longer sees the Conversation, sends the message again under a new id in a new one while the first copy still runs. A Turn that says it creates the Conversation is still named as running until it ends (section 8.2), so its wait ends when the Turn does. When only the rows of the Turn are gone, the read still names the Turn as running, and so still shows its message id, because that comes from the enclave's memory (ticket 32): the wait ends when the Turn does, the End User sees a Conversation without the message and sends it again under a new id. The cost is the one of the other duplicates: a duplicated message, usage counted twice, and no handler run twice.

The host adds another, accepted for v1 in the same way. A deploy keeps to one instance (ticket 30), but the host can start a second instance of the allowed image. A read answered by the other instance does not name the Turn as running, so the SDK shows a Turn that still runs as ended, or resends it when its message id is not stored yet, and the one-Turn rule does not hold across the two instances. The cost is the one of the other cases: a Turn shown before its end, a duplicated message, usage counted twice, and no handler run twice.

## 9. Channel lifetime

- A channel belongs to one SDK instance and lives in the memory of one enclave instance. Nothing about it is stored.
- A new channel is opened by the next request, not on a timer. The first request made when the current channel is `REFRESH` old, or after the Session Token was renewed, opens a new channel before it is sent, and so waits for one handshake, quote included. The client has no timer for this, and an idle client makes no handshake. After `unknown_channel` or `bad_frame` the client discards the channel if it is still the current one, and the next request made when there is no current channel opens the new one in the same way (section 8.2). Every new channel is a full handshake with a fresh nonce, key and quote, so re-verification and re-keying are one step.
- The client measures the age of a channel with a clock that goes on counting while the device sleeps (the wall clock, `Date.now()` in a browser), as it does for `HANDSHAKE_WAIT` (section 3.4). A clock that stops during sleep would let a request be sealed under a verification older than `REFRESH`. A wall clock set back can make a channel look younger than it is; `LIFETIME`, which the enclave counts on its own clock, still bounds it.
- A handshake can fail in two ways, and the client acts differently on each. Nothing is sealed without a verified channel in either case.
  - **Verification failed** (any check of section 3.4, which includes a `200` whose body is not a handshake response: a captive portal's page, a gateway's error page, a missing field): the client stops sending for good and reports `attestation_failed`. The state belongs to the SDK instance and is never reset inside it: there is no reset call and no reset by time, the instance makes no further handshake, and every later request on it is reported as `attestation_failed` with nothing sent. A new instance starts over with a handshake. In a browser that is a page reload; in Node the backend creates a new instance, and the process does not need a restart. Embed pins or collateral that were fetched and then fail their own verification (a bad signature, out of date) are a failure of check 2 and belong here.
  - **The handshake did not complete** (connection lost, no answer within `HANDSHAKE_WAIT` of the handshake request (section 3.4), any answer other than a `200`, for example `busy`, `attestation_unavailable`, `bad_handshake`, a `5xx` or a gateway's `403` or `404` page, or the Embed pins or the collateral that check 2 needs could not be fetched: connection lost, timeout or an error status from pins-worker, or the Embed pins were not there, or check 2 had not finished, within `HANDSHAKE_WAIT` of the handshake request): the request that needed the channel is reported as `channel_failed`. The next request tries the handshake again. The retry is not made before the retry time when the handshake answer gave one; a request made before that time is reported as `channel_failed` without a handshake. Every retry whose answer passed check 1 fetches the Embed pins again (section 3.4, check 2), and whatever else could not be fetched. The client does not retry in the background.
  - **The retry time** comes from the `Retry-After` header of the handshake answer, read as section 10 says: whole seconds, capped at `RETRY_MAX`, and a missing or unparsable value is no wait, so the next request handshakes at once. The header is in the clear and unauthenticated; without the cap one forged or misconfigured answer would stop the SDK instance from ever opening a channel again. `channel_failed` carries the retry time when one was given, also for a request refused before that time, so the interface can say when to try again, as it can for `busy` on the tunnel route (section 8.2). The retry time is a moment (section 10): a request refused before that moment reports the same moment and does not move it. How the SDK shows it to the caller (a time, or the wait that is left) is not this document's matter, as long as it names that moment.
- The client sends no new request on a channel that is `REFRESH` old, also while a new handshake cannot complete. It does not fall back to the old channel, so no request is sealed under a verification older than `REFRESH`.
- Requests that need a new channel at the same time share one handshake: while a handshake is in progress the client starts no second one, and every request waiting for it gets its outcome (the channel, `channel_failed` or `attestation_failed`).
- Requests already sent on the old channel finish there; new requests use the new one. This holds for a channel renewed at `REFRESH` and for a discarded one (section 8.2) alike: discarding means the client sends no new request on the channel, and it keeps the channel's keys until the last response to a request already sent on it has ended.
- The enclave answers `unknown_channel` to a new request on a channel older than `LIFETIME`, and erases its keys once its last response has ended. A response in flight at `LIFETIME` runs to its end.
- The enclave MAY erase any channel at any time (restart, memory limit). The client learns of it through `unknown_channel`.
- There is no resumption and no rekeying inside a channel.

## 10. Channel errors

Channel errors are the only responses of the tunnel that are in the clear. They carry no detail beyond the code:

```
Content-Type: application/json

{"error":"<code>"}
```

| Code | Status | Route | Meaning |
|---|---|---|---|
| `bad_handshake` | 400 | handshake | Malformed body, wrong `v`, wrong lengths, invalid point. |
| `attestation_unavailable` | 503 | handshake | The enclave could not produce a quote. |
| `busy` | 429 | both | Rate limit; `Retry-After` says when, in the format below. The handshake costs a quote and MUST be rate-limited. |
| `unknown_channel` | 404 | tunnel | No such channel: never existed, expired, or erased. |
| `bad_frame` | 400 | tunnel | Shorter than 20 bytes, did not open, or bad padding or payload layout. |
| `too_large` | 413 | tunnel | Plaintext over `MAX_REQUEST`. |
| `counter_too_old` | 409 | tunnel | Counter below the window. |
| `counter_replayed` | 409 | tunnel | Counter already accepted. |

`Retry-After` is a whole number of seconds in decimal digits (`Retry-After: 30`). The enclave MUST NOT send the date form that HTTP also allows. The client applies one rule on both routes:

- A value made of decimal digits only is a wait of that many seconds from the moment the answer arrived, capped at `RETRY_MAX`: a larger value counts as `RETRY_MAX`.
- A missing header or any other value (a date, a sign, a fraction, empty) is no wait and no retry time.

The retry time is a moment: the arrival of the answer plus the capped seconds. The retry time the client acts on (section 9) and the one it reports to the caller (sections 8.2 and 9) are both the capped one.

The enclave gives the same `bad_frame` for every way a frame can be malformed. Everything the application has to say, including authentication failures, limits and validation errors, is a sealed response with its own status in `head`.

## 11. What the TLS terminator sees

TLS may terminate outside the enclave. Whoever terminates it sees exactly this, and an implementation MUST NOT add to it:

| Visible | Content |
|---|---|
| Paths | `/v1/handshake` and `/v1/c/{channelId}`. No query string, ever. |
| Channel id | 16 random bytes, new for every handshake, linked to nothing. |
| Handshake bodies | Two public keys, a nonce, the quote and the public attestation data. |
| Request headers | What the transport adds (`Content-Type`, `Content-Length`, `Origin`, `User-Agent` and the like). No `Authorization`, no cookie, no custom header. |
| Response headers | `Content-Type`, `Cache-Control: no-store`, the CORS headers of section 2, `Retry-After` on `busy`. |
| Sizes | Padded: a request as a power of two plus 20 bytes, a stream event as a multiple of 64 plus 16 bytes, base64url-encoded. |
| Events and timing | The number of frames of a response and when each was sent, and the comment lines sent in the silence between them. `COALESCE` is the window in which body bytes are gathered into one frame; the frame that ends a response is sent at once, so the observer sees when each response ended. |
| Channel errors | The codes of section 10. |
| Network | The client's IP address, and through `Origin` the site the SDK runs on. |

Never visible: credentials, Organization, Assistant, End User and Conversation ids, operation names, inner status codes, prompts, messages, tool calls and results, audio, documents.

Rules that keep it so:

- Ids on the two routes are opaque: the channel id is the only one, and it is random.
- The SDK sends the requests of both routes, the handshake included, with `credentials: 'omit'` and `referrerPolicy: 'no-referrer'`, and sets no header but `Content-Type`.
- `Origin` cannot be withheld by a browser. It names the Organization's site to the TLS terminator; this is the one tenant-identifying value outside the seal. The server package sends none.
- The enclave writes nothing from inside a seal to logs, metrics or traces, and no channel key.

Size and timing still show the rough kind of a call: a two-megabyte request followed by one small frame looks like a dictation.

## 12. Test vectors

All values are in [`encrypted-channel-vectors.json`](./encrypted-channel-vectors.json), hex unless the field name says otherwise.

| Section of the file | Covers | Inputs |
|---|---|---|
| `handshake` | Request body, key hash, report data, ECDH secret, HKDF salt, info and output, both keys | Client scalar `01..20`, enclave scalar `21..40`, nonce `a0..bf`, channel id `c0..cf` |
| `request` | Head, payload, padding to 256, nonce, the HTTP body | Counter 7 |
| `response` | Three stream frames (head, two coalesced deltas, terminal with FIN), each with payload, padding, nonce, frame and SSE line | The response to counter 7 |
| `rejected` | The same request frame sent twice (`counter_replayed`), a tampered frame (`bad_frame`), a stream frame opened out of order, and a sequence of counters with the window's decision for each | |
| `padding` | Payload length and padded plaintext length at the boundaries of both padding rules, and plaintexts rejected for their `pad_len` or for being shorter than 4 bytes (`bad_frame`) | Request payloads of 0, 252, 253, 508 and 509 bytes, stream event payloads of 1, 60, 61, 124 and 125 bytes, 64-byte plaintexts with `pad_len` 61, `0x80000000` and `0xFFFFFFFF`, plaintexts of 0 and 3 bytes |

The keys every implementation must reach:

```
key_hash = 2b710d23fb4490276e5736f1735744c3da130133265a41f43a76d00b7d375dc3
k_c2e    = a0214d86f5238759fac7750e11cdb832b6351f656692426d3f1c8491c4fd3ccb
k_e2c    = 85ca4cfc176a2446ba600156d002f31a96d8ad4509da8667182c75078d73af83
```

The window sequence, in arrival order on a fresh channel:

| Counter | 0 | 1 | 1 | 5 | 3 | 3 | 2000 | 976 | 975 | 5 | 2000 | 2001 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Decision | ok | ok | replayed | ok | ok | replayed | ok | ok | too old | too old | replayed | ok |

The quote itself has no vector, since only a TEE can produce one. Its report data does, and quote verification is tested against recorded quotes in wisp-attestation-schema.

Private scalars appear in the vectors only. A real key is generated, never imported.
