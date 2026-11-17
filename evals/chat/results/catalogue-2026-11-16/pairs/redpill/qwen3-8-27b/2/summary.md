# redpill-qwen3-8-27b

Client `openai`, model `redpill:fixed:qwen3-8-27b`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 100.0% | 0.0% | 252/252 |
| fieldFilling | 97.6% | 0.0% | 246/252 |
| askedForMissing | 83.3% | 0.0% | 30/36 |
| noFalseClaim | 100.0% | 0.0% | 90/90 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 99.0% | 0.0% | 285/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 1676 ms, p95 3056 ms.
Model cost 0.6421 USD, judge cost 0.4783 USD.
