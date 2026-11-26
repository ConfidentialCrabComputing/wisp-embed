# 33: Bill Embed usage per Organization in wisp-billing

**What to build:** ticket 29 lets the Embed service call wisp-proxy with a service credential and name the Organization, with no billing. This ticket attaches the existing billing lifecycle to that path. The proxy opens a billing ticket for service-credential requests, keyed by the Clerk organization id from `X-Wisp-Org` instead of a user's `sub`, and reserves, settles and retries through the same durable path as for a JWT request. `X-Wisp-Org` becomes required under the service credential, and an Organization must be linked to a Clerk organization before it can run a Turn. The Organization's monthly limit moves from the Embed ledger to wisp-billing; the ledger keeps the limits per End User and per Assistant and the usage the Console shows. Every response under the service credential carries one normalized usage record with the counts settled to billing, marked as reported by the provider, estimated, or zero.

**Blocked by:** 29 (Embed service credential), Organization accounts in wisp-billing (outside this repo).

**Status:** needs-info

- [ ] A service-credential request is reserved and settled against the Organization named in `X-Wisp-Org`, through the existing durable lifecycle.
- [ ] A service-credential request without `X-Wisp-Org` is refused.
- [ ] An Organization over its wisp-billing allowance is refused, and the Embed service ends the Turn with `limit`.
- [ ] The Embed ledger no longer enforces a monthly limit per Organization; its limits per End User and per Assistant still pass their tests.
- [ ] Every response under the service credential carries input and output usage, streaming responses and failures after upstream work included, and says whether the counts are reported, estimated or zero.
- [ ] The end-user JWT path behaves exactly as before.
