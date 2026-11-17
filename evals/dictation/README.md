# Dictation evaluation

Measures transcription accuracy and latency through the wisp-proxy `POST /v1/audio/transcriptions` route, and decides whether Whisper large v3 stays the dictation model or Voxtral replaces it. It is a manual evaluation, not a CI gate.

## Status

- The committed clips in `data/` are a **synthetic set**: ten dashboard phrases per language, each spoken by two ElevenLabs voices (`eleven_multilingual_v2`), replayed into a browser `MediaRecorder` (WebM/Opus and MP4/AAC from Chromium). They are far more natural than system voices but still not real speakers, microphones or rooms. Every run on them is marked `synthetic`, and every verdict built from such runs is **provisional**.
- The decision needs consented human recordings (en, ru, de, fr, es, ja; WebM/Opus from Chrome and MP4 from Safari) and real runs of both candidates through the deployed proxy route. Neither exists yet.

## Dataset

`data/manifest.json` lists every clip with its language, container, codec, duration, reference, voice, tags and provenance (`synthetic-tts` or `human`, with the consent record). `latencyClipIDs` names the ~15-second clip used for latency in each container; it is not scored for accuracy.

References are what a correct transcript of the audio should read. `{a|b}` marks accepted alternatives, for example `{450 euros|€450|450 €}` or `{3|three}`. Edits are counted against the closest alternative, and the first alternative's length is the denominator so every model is divided by the same number; put the canonical spoken form first.

To add human recordings, add the files under `data/clips/`, list them in the manifest with `provenance.kind: "human"` and the consent record, and keep the reference faithful to what was said. To rebuild the synthetic set: put `ELEVENLABS_API_KEY` in `.env`, run `pnpm synthesize` (already generated clips are kept in `recorder/.work/`), then `pnpm record`, open the printed URL and press the button.

## Metrics

- Normalization version 1 (`src/normalization.ts`): NFKC, locale lower-casing, currency and percent signs kept as their own tokens (a dropped unit costs an error), every other non-letter non-digit becomes a space. Japanese drops all spaces. Number words are not converted: accept them through reference alternatives.
- WER per language for en, ru, de, fr, es; CER over Unicode code points for ja. Rates are pooled (`Σ edits / Σ reference units`) per repetition, then reported as mean and standard deviation across repetitions. Overall WER pools the space-delimited languages.
- Silence, white noise and mains hum clips have an empty reference: any lexical output counts as a hallucination.
- Latency: from just before the request to the full response body, so it includes upload, proxy routing, billing, provider work and receipt audit. One warm-up per container (billed, excluded from percentiles), then `--latency-runs` samples per container, never retried. p50 and nearest-rank p95.
- Accuracy calls retry rate limits, 5xx server errors and network errors up to three attempts; gateway timeouts (504), `unverified`, routing mismatches, implausible usage and malformed responses are never retried. Billed `usage.seconds` must be within the larger of 2 s and 25% of the clip duration. Any routing mismatch, even during a warm-up, makes the verdict refuse the run. Redirects are refused so the auth header never leaves the proxy, and a `Retry-After` wait ends at the request deadline. Every failure is kept in `errors.jsonl` and excluded from the rates. An empty transcript on a latency sample is a failure, not a fast answer.
- `--model` names a candidate of `preregistration.json`. The harness sends the proxy's catalogue id from its `modelID` (`whisper-large-v3`), which the route requires, and checks that the response names that same model. Voxtral has no `modelID` until wisp-proxy serves it, and the CLI refuses to run it until then.
- Every response must name the provider and upstream model; the proxy only sends them after the attested receipt confirmed that model. A response from another provider or upstream model than the preregistered one (`served` in `preregistration.json`) is a routing failure in `errors.jsonl`; samples record both, and the verdict refuses a run that served anything else.

## Running

```sh
pnpm eval run --client oracle --reps 1   # harness check, expect 0%
pnpm eval run --client null --reps 1     # harness check, expect 100%

PROXY_TOKEN="Bearer <Clerk JWT>" pnpm eval run --model whisper \
  --base-url https://<proxy> --header X-Wisp-Proxy-Auth=PROXY_TOKEN \
  --location <region> --route-version <proxy commit> --reps 3 --latency-runs 10
PROXY_TOKEN=... pnpm eval run --model voxtral ...same options...

pnpm eval verdict results/<whisper run> results/<voxtral run> --out results/verdict.md
```

Header values are read from environment variables (`.env` is git-ignored) and never written to results. Each run writes an immutable `results/<label>/` with `manifest.json` (model, endpoint, location, route version, dataset hash, normalization version, preregistration hash, harness hash, git commit), `samples.jsonl`, `errors.jsonl`, `summary.json` and `summary.md`.

## Preregistered decision

`preregistration.json` is committed before any real run, and its hash is stored in each run; a verdict refuses runs made under another version. It also asks to relaunch a model whose run has more than one failure outside the warm-ups, a clip that succeeded in fewer than two thirds of its repetitions, or a language without results, and anything other than one run of each candidate on the same dataset, normalization, harness source (`src/` content hash), repetitions, endpoint, location, timeout and route version.

Both candidates are always run: "within 5 points of the best" needs a comparator. The owner approved absolute ceilings on top of the ticket's relative rule (20% per language, 15% for Russian) so the less bad of two poor models is never confirmed. Each language has 20 clips (10 phrases, 2 voices), so one word moves its WER by well under a point.

A model passes when every language and the overall WER are at most 20% and within 5 points of the better model, Russian is at most 15%, and the 15-second clip p95 is below 2 s in every container, measured on at least all but one of the planned latency samples. Whisper is confirmed if it passes, otherwise Voxtral replaces it if it passes, otherwise no model passes. Hallucination on silence or noise is reported as a hard warning beside the decision.
