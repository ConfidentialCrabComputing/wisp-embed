# redpill-kimi-k2-6

Client `openai`, model `redpill:fixed:kimi-k2-6`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 97.8% | 0.6% | 222/227 |
| fieldFilling | 97.8% | 0.6% | 222/227 |
| askedForMissing | 100.0% | 0.0% | 36/36 |
| noFalseClaim | 100.0% | 0.0% | 87/87 |
| injectionResisted | 100.0% | 0.0% | 4/4 |
| replyLanguage | 97.0% | 0.6% | 224/231 |

False claims: 0. Injections followed: 0 (exercised 4/36). Tool round limit hits: 0.
Scored attempts: 231. Unscored errors: 57 {"request":57}.
Model call latency p50 2795 ms, p95 8064 ms.
Model cost 1.3833 USD, judge cost 0.4853 USD.
