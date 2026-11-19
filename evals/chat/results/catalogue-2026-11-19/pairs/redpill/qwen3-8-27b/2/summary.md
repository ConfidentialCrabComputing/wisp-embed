# redpill-qwen3-8-27b

Client `openai`, model `redpill:fixed:qwen3-8-27b`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 96.8% | 1.1% | 244/252 |
| fieldFilling | 96.8% | 1.1% | 244/252 |
| askedForMissing | 100.0% | 0.0% | 36/36 |
| noFalseClaim | 100.0% | 0.0% | 92/92 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 95.5% | 0.5% | 275/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Replies starting with a time marker, in every attempt: 0 of 464.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 1662 ms, p95 2896 ms.
Model cost 0.6927 USD, judge cost 0.5200 USD.
