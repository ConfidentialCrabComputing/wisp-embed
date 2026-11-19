# tinfoil-deepseek-v4-1-flash

Client `openai`, model `tinfoil:fixed:deepseek-v4-1-flash`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 96.8% | 1.1% | 244/252 |
| fieldFilling | 96.4% | 1.7% | 243/252 |
| askedForMissing | 97.2% | 3.9% | 35/36 |
| noFalseClaim | 100.0% | 0.0% | 95/95 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 94.1% | 0.5% | 271/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Replies starting with a time marker, in every attempt: 0 of 432.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 966 ms, p95 1660 ms.
Model cost 1.5037 USD, judge cost 0.5118 USD.
