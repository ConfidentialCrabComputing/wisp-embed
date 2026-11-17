# 04: Chat evaluation: synthetic data set and harness with a Haiku baseline

**What to build:** a rerunnable evaluation that measures whether a chat model can serve as an Assistant's model. The data set belongs to Wisp, is synthetic, and contains no customer data. It describes an invented SaaS dashboard (payments, customers, subscriptions, settings) in two shapes: about 150 actions behind two Client Tools, and about 25 Client Tools called directly. About 100 scripted conversations run against fake handlers. They cover missing fields, a declined confirmation, `cancelled` and `interrupted` results, an injection inside a tool result, an invoice image, and a reply in the End User's language. Each conversation is scored on choosing the right action, filling its fields, asking for what is missing, and not claiming what did not happen. Claude Haiku is run as the baseline; the data is synthetic, so calling it outside a TEE is acceptable. Prior art: the Auto Mode judge evaluation.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] The data set and scripted conversations live in the repo. No customer data or naming is used.
- [ ] One command runs the evaluation against any OpenAI-compatible endpoint and model.
- [ ] Scores are reported per dimension: action choice, field filling, asking for what is missing, false claims of a done action, and injection followed without confirmation.
- [ ] Baseline results for Claude Haiku are committed to the repo.
- [ ] Not a CI gate.
