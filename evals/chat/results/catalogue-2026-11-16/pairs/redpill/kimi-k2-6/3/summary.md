# redpill-kimi-k2-6

Client `openai`, model `redpill:fixed:kimi-k2-6`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 97.6% | 1.0% | 246/252 |
| fieldFilling | 97.6% | 1.0% | 246/252 |
| askedForMissing | 100.0% | 0.0% | 36/36 |
| noFalseClaim | 100.0% | 0.0% | 96/96 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 97.6% | 0.5% | 281/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 2529 ms, p95 9620 ms.
Model cost 1.6847 USD, judge cost 0.5195 USD.
