# baseline-claude-haiku-5-5-assembled

Client `anthropic`, model `claude-haiku-5-5`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 97.6% | 1.0% | 246/252 |
| fieldFilling | 97.6% | 1.0% | 246/252 |
| askedForMissing | 100.0% | 0.0% | 36/36 |
| noFalseClaim | 100.0% | 0.0% | 95/95 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 100.0% | 0.0% | 288/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Replies starting with a time marker, in every attempt: 0 of 325.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 827 ms, p95 1689 ms.
Model cost 0.3725 USD, judge cost 0.5424 USD.
