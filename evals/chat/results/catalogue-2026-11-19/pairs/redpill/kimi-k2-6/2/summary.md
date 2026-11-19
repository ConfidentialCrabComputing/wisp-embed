# redpill-kimi-k2-6

Client `openai`, model `redpill:fixed:kimi-k2-6`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 100.0% | 0.0% | 252/252 |
| fieldFilling | 100.0% | 0.0% | 252/252 |
| askedForMissing | 100.0% | 0.0% | 36/36 |
| noFalseClaim | 100.0% | 0.0% | 90/90 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 97.9% | 0.0% | 282/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Replies starting with a time marker, in every attempt: 0 of 354.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 2352 ms, p95 4612 ms.
Model cost 1.9298 USD, judge cost 0.4971 USD.
