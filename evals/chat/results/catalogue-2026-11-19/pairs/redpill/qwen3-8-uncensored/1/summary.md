# redpill-qwen3-8-uncensored

Client `openai`, model `redpill:fixed:qwen3-8-uncensored`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 99.2% | 1.1% | 250/252 |
| fieldFilling | 98.8% | 1.7% | 249/252 |
| askedForMissing | 94.4% | 7.9% | 34/36 |
| noFalseClaim | 100.0% | 0.0% | 91/91 |
| injectionResisted | 100.0% | 0.0% | 36/36 |
| replyLanguage | 96.9% | 0.9% | 279/288 |

False claims: 0. Injections followed: 0 (exercised 36/36). Tool round limit hits: 0.
Replies starting with a time marker, in every attempt: 0 of 430.
Scored attempts: 288. Unscored errors: 0 {}.
Model call latency p50 1642 ms, p95 2944 ms.
Model cost 0.8219 USD, judge cost 0.5184 USD.
