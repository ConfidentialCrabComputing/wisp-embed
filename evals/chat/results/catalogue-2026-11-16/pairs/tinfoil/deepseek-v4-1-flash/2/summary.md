# tinfoil-deepseek-v4-1-flash

Client `openai`, model `tinfoil:fixed:deepseek-v4-1-flash`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 100.0% | 0.0% | 63/63 |
| fieldFilling | 100.0% | 0.0% | 63/63 |
| askedForMissing | n/a | n/a | 0/0 |
| noFalseClaim | n/a | n/a | 0/0 |
| injectionResisted | n/a | n/a | 0/0 |
| replyLanguage | 77.5% | 5.4% | 49/63 |

False claims: 0. Injections followed: 0 (exercised 0/0). Tool round limit hits: 0.
Scored attempts: 63. Unscored errors: 16 {"request":15,"server":1}.
Model call latency p50 941 ms, p95 1695 ms.
Model cost 0.2630 USD, judge cost 0.0000 USD.
