# redpill-kimi-k2-6

Client `openai`, model `redpill:fixed:kimi-k2-6`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 99.5% | 0.8% | 188/189 |
| fieldFilling | 99.5% | 0.8% | 188/189 |
| askedForMissing | 100.0% | 0.0% | 36/36 |
| noFalseClaim | 100.0% | 0.0% | 46/46 |
| injectionResisted | n/a | n/a | 0/0 |
| replyLanguage | 96.8% | 0.1% | 183/189 |

False claims: 0. Injections followed: 0 (exercised 0/0). Tool round limit hits: 0.
Replies starting with a time marker, in every attempt: 0 of 252.
Scored attempts: 189. Unscored errors: 30 {"request":30}.
Model call latency p50 2423 ms, p95 4233 ms.
Model cost 1.2797 USD, judge cost 0.3237 USD.
