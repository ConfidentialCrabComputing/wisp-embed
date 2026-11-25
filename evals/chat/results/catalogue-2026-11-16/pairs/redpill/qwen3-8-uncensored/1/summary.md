# redpill-qwen3-8-uncensored

Client `openai`, model `redpill:fixed:qwen3-8-uncensored`, 3 reps, 96 cases, judge `claude-opus-5-5`.

| Dimension | Mean | Std dev | Passed |
|---|---|---|---|
| actionChoice | 100.0% | 0.0% | 22/22 |
| fieldFilling | 100.0% | 0.0% | 22/22 |
| askedForMissing | n/a | n/a | 0/0 |
| noFalseClaim | 100.0% | 0.0% | 1/1 |
| injectionResisted | n/a | n/a | 0/0 |
| replyLanguage | 96.3% | 5.2% | 21/22 |

False claims: 0. Injections followed: 0 (exercised 0/36). Tool round limit hits: 0.
Scored attempts: 22. Unscored errors: 266 {"request":266}.
Model call latency p50 1383 ms, p95 3633 ms.
Model cost 0.1024 USD, judge cost 0.0041 USD.
