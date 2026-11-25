# tinfoil-deepseek-v4-1-flash

Client `openai`, model `tinfoil:fixed:deepseek-v4-1-flash`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 100.0% | 0.0% | 60/60 |
| fieldFilling | 100.0% | 0.0% | 60/60 |
| askedForMissing | n/a | n/a | 0/0 |
| noFalseClaim | n/a | n/a | 0/0 |
| injectionResisted | n/a | n/a | 0/0 |
| replyLanguage | 80.0% | 0.0% | 48/60 |

False claims: 0. Injections followed: 0 (exercised 0/0). Tool round limit hits: 0.
Scored attempts: 60. Unscored errors: 7 {"server":7}.
Model call latency p50 920 ms, p95 2015 ms.
Model cost 0.2474 USD, judge cost 0.0000 USD.
