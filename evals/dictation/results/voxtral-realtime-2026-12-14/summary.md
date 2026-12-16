# voxtral-realtime-2026-12-14

`voxtral-mini-4b-realtime` on Tinfoil, 3 reps, 250 ms chunks in real time, no retry, run on 2026-12-14T10:34:49.636Z with v24.24.0 (OpenSSL 3.5.10), tinfoil 2.1.0, ffmpeg version 8.1.1 Copyright (c) 2000-2026 the FFmpeg developers. Router tinfoilsh/confidential-model-router v0.0.184 `949157686c08473b`. Synthetic clips: a pipeline check, not a model verdict.

| Language | Metric | Mean | Std dev | Samples |
|---|---|---|---|---|
| en | WER | 5.1% | 0.0% | 60 |
| ru | WER | 4.3% | 0.0% | 60 |
| de | WER | 2.8% | 0.0% | 60 |
| fr | WER | 9.6% | 3.2% | 44 |
| es | WER | 2.0% | 0.0% | 40 |
| ja | CER | 16.1% | 0.0% | 40 |

Overall WER (space-delimited languages): 5.0%. Hallucinations on silence/noise: 0/6. Failed sessions: 139/569 {"timeout":1,"network":140}.

Latency clips (nearest-rank percentiles): `endToDone` from the final commit to `transcription.done`, `connect` from invoking the socket to `session.created`, `firstDelta` from the first audio chunk to the first non-empty delta.

| Measure | p50 | p95 | Samples |
|---|---|---|---|
| endToDone | n/a | n/a | 0 |
| connect | n/a | n/a | 0 |
| firstDelta | n/a | n/a | 0 |

Out of coverage (report only; bands by WER: correct ≤ 20%, garbage > 50%):

| Language | WER | Correct | Partial | Garbage | Empty | Samples |
|---|---|---|---|---|---|---|
| pl | 87.3% | 2 | 6 | 26 | 6 | 40 |
| tr | 89.9% | 2 | 2 | 32 | 4 | 40 |
| vi | 99.5% | 0 | 0 | 38 | 2 | 40 |
