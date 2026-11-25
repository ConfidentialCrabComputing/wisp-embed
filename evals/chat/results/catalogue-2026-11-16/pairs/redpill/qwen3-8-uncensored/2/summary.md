# redpill-qwen3-8-uncensored

Client `openai`, model `redpill:fixed:qwen3-8-uncensored`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 98.8% | 1.0% | 249/252 |
| fieldFilling | 96.8% | 0.6% | 244/252 |
| askedForMissing | 83.3% | 0.0% | 30/36 |
| noFalseClaim | 100.0% | 0.0% | 92/92 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 97.6% | 0.5% | 281/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 1.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 1609 ms, p95 4281 ms.
Model cost 0.7306 USD, judge cost 0.4877 USD.
