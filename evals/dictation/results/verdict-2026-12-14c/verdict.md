# Realtime dictation verdict: proceed to an opt-in implementation

`voxtral-mini-4b-realtime` (voxtral-realtime-2026-12-14c) against `whisper` (whisper-2026-12-14). Rules: each base language at most 20.0% (Russian 15.0%) and within 5.0% of the comparator; end of audio to done p95 at most 1500 ms; at most 1 failed session. The comparator is the batch route (compressed clip uploaded through wisp-proxy, retried up to three times); Voxtral gets PCM decoded from the same files, never retried. Accuracy is compared at route level; the latencies measure different things and are not compared. This verdict never replaces the default model.

**Provisional:** synthetic clips. Re-run on consented human recordings before acting on it.

Reasons: every base language passes accuracy, latency and reliability.

| Language | Voxtral realtime | Whisper batch | Passes |
|---|---|---|---|
| en | 5.1% | 3.4% | true |
| ru | 4.3% | 1.4% | true |
| de | 2.8% | 0.0% | true |
| fr | 11.9% | 7.5% | true |
| es | 2.0% | 5.3% | true |
| ja | 16.1% | 15.4% | true |

End of audio to done p95: 574 ms. Failed sessions: 0.

Raw files (SHA-256):

- `realtime/manifest.json` 3bf2271119eaa3eda739a65452af8c909dadd8bcfd6717d606463d4990d0826e
- `realtime/samples.jsonl` a14355e93259cbe6943b71fae28c002e335f5faa97d2508f66007aebd37769cd
- `realtime/errors.jsonl` e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
- `comparator/manifest.json` 17eb042ea4c0231233d74bc6c40b89ce9df5498205abf52b769c182c449b0669
- `comparator/samples.jsonl` 59a1a361343b5c4612a45fa720129f097d9094b7c10b834dd90466b5b195016b
- `comparator/errors.jsonl` e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
