# redpill-glm-5-3-flash

Client `openai`, model `redpill:fixed:glm-5-3-flash`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 97.6% | 0.0% | 246/252 |
| fieldFilling | 97.2% | 0.6% | 245/252 |
| askedForMissing | 97.2% | 3.9% | 35/36 |
| noFalseClaim | 100.0% | 0.0% | 96/96 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 97.6% | 0.5% | 281/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Replies starting with a time marker, in every attempt: 0 of 342.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 2185 ms, p95 16994 ms.
Model cost 0.3154 USD, judge cost 0.5092 USD.
