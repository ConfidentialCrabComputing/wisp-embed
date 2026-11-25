# redpill-deepseek-v4-1-flash

Client `openai`, model `redpill:fixed:deepseek-v4-1-flash`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 95.2% | 1.0% | 240/252 |
| fieldFilling | 95.2% | 1.0% | 240/252 |
| askedForMissing | 100.0% | 0.0% | 36/36 |
| noFalseClaim | 100.0% | 0.0% | 93/93 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 93.1% | 0.5% | 268/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Replies starting with a time marker, in every attempt: 0 of 432.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 1811 ms, p95 2793 ms.
Model cost 1.7396 USD, judge cost 0.5080 USD.
