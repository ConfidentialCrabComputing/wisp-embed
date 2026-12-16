# whisper-2026-12-14

Model `whisper` via `proxy`, served by redpill openai/whisper-large-v3, 3 reps, run from phala-prod9 on 2026-12-14T10:32:01.548Z. Synthetic clips: this run is a pipeline check, not a model verdict.

| Language | Metric | Mean | Std dev | Samples |
|---|---|---|---|---|
| en | WER | 3.4% | 0.0% | 60 |
| ru | WER | 1.4% | 0.0% | 60 |
| de | WER | 0.0% | 0.0% | 60 |
| fr | WER | 7.5% | 0.0% | 60 |
| es | WER | 5.3% | 0.0% | 60 |
| ja | CER | 15.4% | 0.0% | 60 |

Overall WER (space-delimited languages): 3.7%. Hallucinations on silence/noise: 3/9.

| Container | Codec | Clip | p50 | p95 | Samples |
|---|---|---|---|---|---|
| webm | opus | 14.95 s | 1049 ms | 1443 ms | 10 |
| mp4 | mp4a.40.2 | 14.95 s | 990 ms | 1361 ms | 10 |

Unscored errors: 0 {}. Billed 1620 s, 0.1620 USD.
