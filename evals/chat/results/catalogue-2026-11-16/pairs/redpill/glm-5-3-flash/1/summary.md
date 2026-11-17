# redpill-glm-5-3-flash

Client `openai`, model `redpill:fixed:glm-5-3-flash`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 99.2% | 1.1% | 250/252 |
| fieldFilling | 96.8% | 1.1% | 244/252 |
| askedForMissing | 83.3% | 0.0% | 30/36 |
| noFalseClaim | 100.0% | 0.0% | 92/92 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 97.9% | 0.0% | 282/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 2358 ms, p95 5413 ms.
Model cost 0.2863 USD, judge cost 0.4720 USD.
