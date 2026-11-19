# redpill-kimi-k3-1-pro

Client `openai`, model `redpill:fixed:kimi-k3-1-pro`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 98.4% | 0.6% | 248/252 |
| fieldFilling | 98.4% | 0.6% | 248/252 |
| askedForMissing | 100.0% | 0.0% | 36/36 |
| noFalseClaim | 100.0% | 0.0% | 91/91 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 100.0% | 0.0% | 288/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Replies starting with a time marker, in every attempt: 0 of 724.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 1211 ms, p95 2214 ms.
Model cost 4.6486 USD, judge cost 0.5164 USD.
