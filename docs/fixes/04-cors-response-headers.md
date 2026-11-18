# 04: CORS response headers: expose `Retry-After`, cache the preflight

**What to build:** section 2 of `docs/spec/encrypted-channel.md` says only that both routes answer preflight for any origin. Three things are missing, and section 11 forbids adding anything the spec does not list.

- CORS headers are on every response of both routes, channel errors included. A `429` without them is unreadable to a browser SDK, which then sees a network error in place of `busy`.
- `Access-Control-Expose-Headers: Retry-After` on responses. `Retry-After` is not a CORS-safelisted response header, so without this a browser SDK reads it as null.
- `Access-Control-Max-Age: 1800` on preflight responses. Both routes always trigger a preflight (`application/json`, `application/octet-stream`), and Chrome caches it for 5 seconds by default, so nearly every request would pay an extra round trip. 1800 equals `LIFETIME`; the tunnel URL does not live longer.

**Blocked by:** None. Fix 03 relies on `Retry-After` being readable.

**Status:** ready-for-agent

- [ ] Section 2 lists the CORS response headers with these values and says they are on error responses too.
- [ ] The "Response headers" row of section 11 agrees with section 2.
- [ ] Ticket 20's acceptance gains a test: a cross-origin request answered with `busy` lets the SDK read the code and `Retry-After`.
