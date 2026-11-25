# tinfoil-deepseek-v4-1-flash

Client `openai`, model `tinfoil:fixed:deepseek-v4-1-flash`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 96.0% | 1.1% | 242/252 |
| fieldFilling | 95.6% | 1.5% | 241/252 |
| askedForMissing | 97.2% | 3.9% | 35/36 |
| noFalseClaim | 100.0% | 0.0% | 96/96 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 94.4% | 0.5% | 272/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 969 ms, p95 2044 ms.
Model cost 1.3535 USD, judge cost 0.5154 USD.
