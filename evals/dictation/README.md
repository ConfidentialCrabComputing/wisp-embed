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

### Full-stack release measures

`pnpm release:stack smoke|cold|long-stack|soak` runs the SDK and a local Embed service against wisp-proxy. Set `PROXY_URL` and `PROXY_SERVICE_CREDENTIAL`, and `CLERK_ORGANIZATION_ID` to the Clerk organization wisp-proxy bills for the run: the service names it to wisp-proxy in `X-Wisp-Org` on every call. Each measure links it to its own Organization until it ends, so two measures on the same database cannot name the same Clerk organization at once, and it must not be linked to another Organization there, such as the Console's. A deployed proxy is refused without it. A proxy on `http://127.0.0.1` gets a new random organization when it is not set. The memory measure (`pnpm release:service memory`) runs behind a fake wisp-proxy, so it links random organizations, through one shared database pool of 4 connections.

## Preregistered decision

`preregistration.json` is committed before any real run, and its hash is stored in each run; a verdict refuses runs made under another version. It also asks to relaunch a model whose run has more than one failure outside the warm-ups, a clip that succeeded in fewer than two thirds of its repetitions, or a language without results, and anything other than one run of each candidate on the same dataset, normalization, harness source (`src/` content hash), repetitions, endpoint, location, timeout and route version.

Both candidates are always run: "within 5 points of the best" needs a comparator. The owner approved absolute ceilings on top of the ticket's relative rule (20% per language, 15% for Russian) so the less bad of two poor models is never confirmed. Each language has 20 clips (10 phrases, 2 voices), so one word moves its WER by well under a point.

A model passes when every language and the overall WER are at most 20% and within 5 points of the better model, Russian is at most 15%, and the 15-second clip p95 is below 2 s in every container, measured on at least all but one of the planned latency samples. Whisper is confirmed if it passes, otherwise Voxtral replaces it if it passes, otherwise no model passes. Hallucination on silence or noise is reported as a hard warning beside the decision.

## Realtime spike (issue 157)

Measures Voxtral Mini 4B Realtime (`voxtral-mini-4b-realtime`) on Tinfoil's realtime WebSocket, called directly from this machine. It bypasses wisp-proxy, the Embed service, billing and the Wisp guarantee: it answers whether the model is worth an opt-in implementation, not how to ship it.

### Runtime

The `tinfoil` SDK pins the WebSocket's TLS key to the attested router, which needs Node `^22.23.4 || ^24.22.1 || >=26.12.1` built with OpenSSL 3.5 or later (post-quantum key exchange). The commands refuse any other runtime before they read the key. CI runs Node 22 with OpenSSL 3.0, so no test opens a real socket.

```sh
export PATH=$HOME/.nvm/versions/node/v24.24.0/bin:$PATH   # or any supported Node
```

`TINFOIL_API_KEY` is read from the repository `.env` or this package's `.env`.

### Trust

The SDK verifies the Tinfoil router (`tinfoilsh/confidential-model-router`: envelope, provenance, quote and policy) and the preregistration refuses any other repository inside that verification. The hop from the router to the model enclave is Tinfoil's and is not verified by this client. The router digest is recorded in every run instead of pinned, because Tinfoil releases the router often.

### Protocol

The server speaks vLLM's realtime dialect, not OpenAI's:

1. Wait for `session.created`.
2. Send `{"type":"session.update","model":"voxtral-mini-4b-realtime"}`; the model is a top-level field.
3. Send `{"type":"input_audio_buffer.commit"}` to start. Without it the server emits nothing.
4. Send `input_audio_buffer.append` events with base64 PCM16 mono 16 kHz, here in 250 ms chunks paced on an absolute schedule.
5. Send `{"type":"input_audio_buffer.commit","final":true}`.
6. Read `transcription.delta` events (many are empty), then `transcription.done` with the text and token usage. The server then closes with 1000.

### Commands

```sh
pnpm realtime probe                       # 0A: connection, aborts, missing final, timeout, refused pins
pnpm synthesize:extra                     # out-of-coverage voices (pl, tr, vi) with ElevenLabs eleven_v3
pnpm realtime run --extra ~/Benchmarks/wisp-embed-dictation/voices/out-of-coverage
pnpm eval run --model whisper ...         # the comparator, through the proxy as above
pnpm realtime verdict results/<realtime run> results/<whisper run>
pnpm realtime:demo                        # local page: microphone to Voxtral, 127.0.0.1 only
```

The out-of-coverage voices live outside the repository, in `$DICTATION_VOICES_DIR` or `~/Benchmarks/wisp-embed-dictation/voices/out-of-coverage/`, with a `manifest.json` in the format of `src/realtime/extraDataset.ts`. Their hash is stored in the run apart from the base dataset's. They are reported in bands (empty, correct up to 20%, partial, garbage above 50%) and never decide the verdict: review their transcripts by hand for a wrong language or a refusal.

`run` refuses uncommitted code outside `results/`. Each command writes an immutable `results/<label>/` (or `--out <dir>`): `probe.json` and `probe.md`; or `manifest.json` (router verification, runtime, ffmpeg version, dataset and preregistration hashes, git commit), `samples.jsonl` (with each clip's PCM hash), `errors.jsonl`, `summary.json` and `summary.md`; or `verdict.json` and `verdict.md`. Billing is not read: the inference key cannot reach Tinfoil's billing API, so every session records its UTC window and, once the server sent one, its session ID, failures included, for a Tinfoil account owner to match.

### Measures

- Accuracy and normalization are those of the batch harness. Each base clip is decoded once with ffmpeg and streamed once per repetition. No session is retried; every failure is kept with its kind (`timeout`, `upstreamClosed`, `upstreamError`, `malformedEvent`, `verification`, `network`, `harness`).
- Latency per session: `openMs` (socket open), `connectMs` (invocation to `session.created`), `firstDeltaMs` (first non-empty delta after the first chunk), `endToDoneMs` (final commit to `transcription.done`), `wallMs`, and the pacing lag. One warm-up per latency clip, then `latencyRuns` runs. Percentiles are nearest-rank, so the p95 of 10 samples is the largest.

### Preregistered decision

`preregistration-realtime.json` is committed before the first run, and its hash is stored in each run. The verdict recomputes every figure from the raw files of both runs and returns:

- **invalid** when the comparator is not Whisper or lacks a clip in a repetition, the base datasets or normalizations differ, the run is under another preregistration or from uncommitted code, a language has no result, or the run recorded fewer sessions than it planned;
- **stop** when a base language is above 20% (15% for Russian) or more than 5 points worse than Whisper;
- **another spike** when accuracy passes but the end-to-done p95 is above 1500 ms or more than one accuracy or latency session failed (an empty latency transcript is a failure);
- **proceed to an opt-in implementation** otherwise. Voxtral never replaces the default model from this spike.

A verdict on the synthetic set is provisional.
