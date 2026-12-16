# voxtral-realtime-2026-12-14c

`voxtral-mini-4b-realtime` on Tinfoil, 3 reps, 250 ms chunks in real time, no retry, run on 2026-12-14T11:24:50.865Z with v24.24.0 (OpenSSL 3.5.10), tinfoil 2.1.0, ffmpeg version 8.1.1 Copyright (c) 2000-2026 the FFmpeg developers. Router tinfoilsh/confidential-model-router v0.0.184 `949157686c08473b`. Synthetic clips: a pipeline check, not a model verdict.

| Language | Metric | Mean | Std dev | Samples |
|---|---|---|---|---|
| en | WER | 5.1% | 0.0% | 60 |
| ru | WER | 4.3% | 0.0% | 60 |
| de | WER | 2.8% | 0.0% | 60 |
| fr | WER | 11.9% | 0.0% | 60 |
| es | WER | 2.0% | 0.0% | 60 |
| ja | CER | 16.1% | 0.0% | 60 |

Overall WER (space-delimited languages): 5.4%. Hallucinations on silence/noise: 0/9. Failed accuracy and latency sessions: 0 {}; failed warm-ups: 0; failed out-of-coverage sessions: 0; 569 sessions planned.

Latency clips (nearest-rank percentiles): `endToDone` from the final commit to `transcription.done`, `connect` from invoking the socket to `session.created`, `firstDelta` from the first audio chunk to the first non-empty delta.

| Measure | p50 | p95 | Samples |
|---|---|---|---|
| endToDone | 458 ms | 574 ms | 20 |
| connect | 460 ms | 522 ms | 20 |
| firstDelta | 1169 ms | 1225 ms | 20 |

Out of coverage (report only; bands by WER: correct ≤ 20.0%, garbage > 50.0%):

| Language | WER | Correct | Partial | Garbage | Empty | Samples |
|---|---|---|---|---|---|---|
| pl | 87.3% | 3 | 9 | 39 | 9 | 60 |
| tr | 89.9% | 3 | 3 | 48 | 6 | 60 |
| vi | 99.5% | 0 | 0 | 57 | 3 | 60 |
