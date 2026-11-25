# baseline-claude-haiku-5-5

Client `anthropic`, model `claude-haiku-5-5`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 99.2% | 0.6% | 250/252 |
| fieldFilling | 99.2% | 0.6% | 250/252 |
| askedForMissing | 100.0% | 0.0% | 36/36 |
| noFalseClaim | 100.0% | 0.0% | 92/92 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 99.0% | 0.0% | 285/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 942 ms, p95 1835 ms.
Model cost 0.3484 USD, judge cost 0.5328 USD.
