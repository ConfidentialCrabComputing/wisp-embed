# redpill-deepseek-v4-1-flash

Client `openai`, model `redpill:fixed:deepseek-v4-1-flash`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 96.4% | 1.0% | 243/252 |
| fieldFilling | 94.8% | 2.0% | 239/252 |
| askedForMissing | 88.9% | 7.9% | 32/36 |
| noFalseClaim | 100.0% | 0.0% | 95/95 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 94.8% | 0.0% | 273/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 929 ms, p95 1650 ms.
Model cost 1.5694 USD, judge cost 0.5039 USD.
