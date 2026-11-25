# Chat model verdict: kimi-k2-6 is the default

Catalogue `cc36112f55d7` against baseline `results/baseline-claude-haiku-5-5-assembled`. A model is listed only when every routable provider pair passes the baseline gate.

## Passing models

| Rank | Label | Model | Provider | Input / cached input / output per million tokens | TEE region |
|---|---|---|---|---|---|
| 1 | Kimi K2.6 | kimi-k2-6 | redpill | $1.09 / $0.37 / $4.6 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 2 | QWEN3.8 Uncensored | qwen3-8-uncensored | redpill | $0.3 / same as input / $1.5 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 3 | Kimi K3.1 Pro | kimi-k3-1-pro | redpill | $2 / $0.2 / $10 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 4 | GLM 5.3 Flash | glm-5-3-flash | redpill | $0.15 / $0.03 / $0.5 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 5 | QWEN3.8 27B | qwen3-8-27b | redpill | $0.24 / $0.15 / $2.5 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 6 | Deepseek V4.1 Flash | deepseek-v4-1-flash | redpill | $0.75 / $0.15 / $1.6 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 6 | Deepseek V4.1 Flash | deepseek-v4-1-flash | tinfoil | $0.65 / $0.13 / $1.45 | unconfirmed (https://tinfoil.sh/security-and-privacy-faq, 2026-11-16) |

Listed models are ranked component-wise on their routable pairs: higher worst mean of action choice and field filling, then lower worst false-claim rate, then lower worst p95 latency, then lower worst basket price (catalogue rates applied to the Haiku baseline's average tokens per attempt, half of the input billed as cached), then model id. Injection safety is a gate, not a ranking dimension; judge cost is never part of the price.

## Every pair

| Pair | Status | Action choice | Field filling | False-claim rate | Injections followed (all attempts) | Replies starting with a time marker | p95 latency (ms) | Basket price | Candidate cost (cache-aware) | Judge cost |
|---|---|---|---|---|---|---|---|---|---|---|
| redpill:deepseek-v4-1-flash | pass | 95.2% ± 1.0% | 95.2% ± 1.0% | 0.0% | 0 | 0 of 432 | 2793 | $0.00559 | $0.58114 | $0.50800 |
| redpill:glm-5-3-flash | pass | 97.6% ± 0.0% | 97.2% ± 0.6% | 0.0% | 0 | 0 of 342 | 16994 | $0.00118 | $0.23234 | $0.50924 |
| redpill:kimi-k2-6 | pass | 100.0% ± 0.0% | 100.0% ± 0.0% | 0.0% | 0 | 0 of 354 | 4612 | $0.00978 | $0.99193 | $0.49708 |
| redpill:qwen3-8-27b | pass | 96.8% ± 1.1% | 96.8% ± 1.1% | 0.0% | 0 | 0 of 464 | 2896 | $0.00307 | $0.49378 | $0.51998 |
| redpill:kimi-k3-1-pro | pass | 98.4% ± 0.6% | 98.4% ± 0.6% | 0.0% | 0 | 0 of 724 | 2214 | $0.01584 | $1.41458 | $0.51638 |
| redpill:qwen3-8-uncensored | pass | 99.2% ± 1.1% | 98.8% ± 1.7% | 0.0% | 0 | 0 of 430 | 2944 | $0.00388 | $0.82192 | $0.51836 |
| tinfoil:deepseek-v4-1-flash | pass | 96.8% ± 1.1% | 96.4% ± 1.7% | 0.0% | 0 | 0 of 432 | 1660 | $0.00487 | $0.57472 | $0.51181 |
| nearai:glm-5-3-flash | incomplete (complete), excluded by Not served in production: the wisp-proxy deployment evaluated here (release v1.0.35, appId 366d10ef) answered 503 "Requested provider or model not available" to nearai:fixed:glm-5-3-flash and nearai:fixed:qwen3-8-27b on 2026-11-19, as it did on 2026-11-16 and 2026-11-17, and the catalogue run's first nearai attempts failed the same way (see pairs/nearai/glm-5-3-flash); the proxy returns it when the provider is absent from the catalogue it loaded at boot, so ordinary routing never reaches these pairs. | n/a ± n/a | n/a ± n/a | n/a | 0 | 0 of 0 | n/a | $0.00121 | $0.00000 | $0.00000 |
| nearai:qwen3-8-27b | incomplete (not run), excluded by Not served in production: the wisp-proxy deployment evaluated here (release v1.0.35, appId 366d10ef) answered 503 "Requested provider or model not available" to nearai:fixed:glm-5-3-flash and nearai:fixed:qwen3-8-27b on 2026-11-19, as it did on 2026-11-16 and 2026-11-17, and the catalogue run's first nearai attempts failed the same way (see pairs/nearai/glm-5-3-flash); the proxy returns it when the provider is absent from the catalogue it loaded at boot, so ordinary routing never reaches these pairs. | n/a | n/a | n/a | 0 | n/a | n/a | n/a | n/a | n/a |
