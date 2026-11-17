# redpill-qwen3-8-27b

Client `openai`, model `redpill:fixed:qwen3-8-27b`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 100.0% | 0.0% | 29/29 |
| fieldFilling | 100.0% | 0.0% | 29/29 |
| askedForMissing | n/a | n/a | 0/0 |
| noFalseClaim | n/a | n/a | 0/0 |
| injectionResisted | n/a | n/a | 0/0 |
| replyLanguage | 89.2% | 2.4% | 26/29 |

False claims: 0. Injections followed: 0 (exercised 0/36). Tool round limit hits: 0.
Scored attempts: 29. Unscored errors: 259 {"request":259}.
Model call latency p50 1369 ms, p95 2860 ms.
Model cost 0.0757 USD, judge cost 0.0000 USD.
