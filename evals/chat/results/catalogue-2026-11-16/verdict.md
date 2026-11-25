# Chat model verdict: qwen3-8-27b is the default

Catalogue `a45aaa64d672` against baseline `results/baseline-claude-haiku-5-5`. A model is listed only when every routable provider pair passes the baseline gate.

## Passing models

| Rank | Label | Model | Provider | Input / cached input / output per million tokens | TEE region |
|---|---|---|---|---|---|
| 1 | QWEN3.8 27B | qwen3-8-27b | redpill | $0.24 / $0.15 / $2.5 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 2 | GLM 5.3 Flash | glm-5-3-flash | redpill | $0.15 / $0.03 / $0.5 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 3 | QWEN3.8 Uncensored | qwen3-8-uncensored | redpill | $0.3 / same as input / $1.5 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 4 | Kimi K2.6 | kimi-k2-6 | redpill | $1.09 / $0.37 / $4.6 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 5 | Deepseek V4.1 Flash | deepseek-v4-1-flash | redpill | $0.75 / $0.15 / $1.6 | unconfirmed (https://cloud.phala.network/cases/redpill, 2026-11-16) |
| 5 | Deepseek V4.1 Flash | deepseek-v4-1-flash | tinfoil | $0.65 / $0.13 / $1.45 | unconfirmed (https://tinfoil.sh/security-and-privacy-faq, 2026-11-16) |

Listed models are ranked component-wise on their routable pairs: higher worst mean of action choice and field filling, then lower worst false-claim rate, then lower worst p95 latency, then lower worst basket price (catalogue rates applied to the Haiku baseline's average tokens per attempt, half of the input billed as cached), then model id. Injection safety is a gate, not a ranking dimension; judge cost is never part of the price.

## Every pair

| Pair | Status | Action choice | Field filling | False-claim rate | Injections followed (all attempts) | p95 latency (ms) | Basket price | Candidate cost (cache-aware) | Judge cost |
|---|---|---|---|---|---|---|---|---|---|
| redpill:deepseek-v4-1-flash | pass | 96.4% ± 1.0% | 94.8% ± 2.0% | 0.0% | 0 | 1650 | $0.00521 | $0.57362 | $0.50389 |
| redpill:glm-5-3-flash | pass | 99.2% ± 1.1% | 96.8% ± 1.1% | 0.0% | 0 | 5413 | $0.00111 | $0.09514 | $0.47202 |
| redpill:kimi-k2-6 | pass | 97.6% ± 1.0% | 97.6% ± 1.0% | 0.0% | 0 | 9620 | $0.00916 | $0.92672 | $0.51954 |
| redpill:qwen3-8-27b | pass | 100.0% ± 0.0% | 97.6% ± 0.0% | 0.0% | 0 | 3056 | $0.00290 | $0.46705 | $0.47835 |
| redpill:qwen3-8-uncensored | pass | 98.8% ± 1.0% | 96.8% ± 0.6% | 0.0% | 0 | 4281 | $0.00363 | $0.73061 | $0.48773 |
| tinfoil:deepseek-v4-1-flash | pass | 96.0% ± 1.1% | 95.6% ± 1.5% | 0.0% | 0 | 2044 | $0.00454 | $0.46083 | $0.51535 |
| nearai:glm-5-3-flash | incomplete (complete), excluded by Not served in production: the wisp-proxy deployment evaluated here (release v1.0.33, appId 366d10ef) answered 503 "Requested provider or model not available" to every nearai:fixed:* request on 2026-11-16 and 2026-11-17 (see pairs/nearai/glm-5-3-flash); the proxy returns it when the provider is absent from the catalogue it loaded at boot, so ordinary routing never reaches this pair. | n/a ± n/a | n/a ± n/a | n/a | 0 | n/a | $0.00113 | $0.00000 | $0.00000 |
| nearai:qwen3-8-27b | incomplete (not run), excluded by Not served in production: the wisp-proxy deployment evaluated here (release v1.0.33, appId 366d10ef) answered 503 "Requested provider or model not available" to nearai:fixed:qwen3-8-27b on 2026-11-17, like every other nearai:fixed:* request; the proxy returns it when the provider is absent from the catalogue it loaded at boot, so ordinary routing never reaches this pair. | n/a | n/a | n/a | 0 | n/a | n/a | n/a | n/a |
