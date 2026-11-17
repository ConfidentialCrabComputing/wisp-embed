# 10: Model catalogue in the service configuration

**What to build:** the list of models an Assistant may use is part of the service's configuration, not the proxy's tiers. Each entry has a short label, a price per token, the regions its TEE providers run in, and whether it reads images. One entry is the default. The API exposes the list so the Console can offer it. Adding a model, after it passes the evaluation, is a configuration change. When a model is withdrawn, its Assistants move to the default, and the Assistant records that this happened so the Console can say so.

**Blocked by:** 09 (Organizations, API keys and the Assistant configuration API).

**Status:** ready-for-agent

- [ ] Creating an Assistant without a model selects the default.
- [ ] Choosing a model outside the list is refused.
- [ ] After a model is withdrawn from configuration, its Assistants' next Turn uses the default, and reading the Assistant shows that it was moved.
- [ ] The list is readable over the API with label, price, regions and image support.
