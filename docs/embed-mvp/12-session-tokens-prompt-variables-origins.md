# 12: Session Tokens, Prompt Variables and allowed origins

**What to build:** an Organization's backend mints a Session Token for one Assistant and one End User id with a single call in the server package (the framework-free SDK core running in Node). The token carries the Prompt Variables, lives 15 minutes, and is signed with a key derived from the service's root key. It is verified without a database lookup. Locally the root key comes from configuration; the enclave source arrives with the deploy ticket. Every browser call is bounded by its token. The service substitutes Prompt Variables only into the slots the template declares. They total at most 8 KB, the browser cannot set or change them, and each Turn uses the variables of the token it was sent with. Browser requests are accepted only from the Assistant's allowed origins. The SDK takes a callback that fetches a fresh token and calls it 2 minutes before expiry. The End User id is opaque, at most 256 characters, and unique within the Organization. There is no revocation: the short life is the revocation.

**Blocked by:** 10 (Organizations, API keys and the Assistant configuration API).

**Status:** ready-for-agent

- [ ] A backend mints a token through the server package with one call, using its API key. The API key is never needed in the browser.
- [ ] Expired, forged and wrong-Assistant tokens are refused (HTTP API test).
- [ ] A request from an origin not on the Assistant is refused.
- [ ] Prompt Variables over 8 KB, or not declared by the template, are refused at minting.
- [ ] Changed variables in a new token show up in the next Turn of the same Conversation.
- [ ] An SDK test sees the renewal callback called before expiry, and Turns keep working across the renewal.
- [ ] An End User id longer than 256 characters is refused.
