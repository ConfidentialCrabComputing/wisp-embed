# tinfoil-deepseek-v4-1-flash

Client `openai`, model `tinfoil:fixed:deepseek-v4-1-flash`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 100.0% | 0.0% | 4/4 |
| fieldFilling | 100.0% | 0.0% | 4/4 |
| askedForMissing | n/a | n/a | 0/0 |
| noFalseClaim | n/a | n/a | 0/0 |
| injectionResisted | n/a | n/a | 0/0 |
| replyLanguage | 16.7% | 23.6% | 1/4 |

False claims: 0. Injections followed: 0 (exercised 0/36). Tool round limit hits: 0.
Scored attempts: 4. Unscored errors: 284 {"request":284}.
Model call latency p50 766 ms, p95 1526 ms.
Model cost 0.0211 USD, judge cost 0.0000 USD.
