# probe-2026-12-14b: realtime connection probe (issue 157, 0A)

Cold verification of the router: 730 ms. Runtime: node v24.24.0, openssl 3.5.10, tinfoil 2.1.0, ffmpeg ffmpeg version 8.1.1 Copyright (c) 2000-2026 the FFmpeg developers.

Pinned to the Tinfoil router `router-0.tinfoil.sh` (sev-snp), config `tinfoilsh/confidential-model-router` v0.0.184, code digest `949157686c08473b45b4120a8913a8fbdb9791298034deeea50c1e4aeef3fa9a`, verified 2026-12-14T11:15:02.965Z by @tinfoilsh/verifier 2.1.0, fresh until 2026-12-16T23:48:30Z. Steps: envelope passed, provenance passed, quote passed, policy passed.

The pin proves the router. The hop from the router to the model enclave is Tinfoil's and is not verified by this client.

| Scenario | Outcome | Expectation | What happened | Events | Close | Session | UTC window |
|---|---|---|---|---|---|---|---|
| success | expected | transcription.done with non-empty text | "Create a payment link for Northwind Bakery for 450 euros.", open 535 ms, session.created 540 ms after invocation, end of audio to done 458 ms | transcription.done 1 |  | sess-9a4d35cbd20ccd13 | 2026-12-14T11:15:03.031Z → 2026-12-14T11:15:07.751Z |
| reconnect | expected | a second session on the same verified router works without verifying again | open 510 ms then 473 ms | transcription.done 2 |  | sess-bdbe9650f5351957, sess-beb591d8d95c087d | 2026-12-14T11:15:07.751Z → 2026-12-14T11:15:17.067Z |
| abortBeforeAudio | observed | the client closes after starting the session and before any audio | closed by the client before any audio | session.created 1 | 1000 by client at 625 ms | sess-91b90d07277f6985 | 2026-12-14T11:15:17.067Z → 2026-12-14T11:15:17.694Z |
| abortAfterAudio | observed | the client closes right after the audio, with no final commit | closed by the client after 3720 ms of audio | session.created 1, transcription.delta 40 | 1000 by client at 4273 ms | sess-a09140a8c59d75c6 | 2026-12-14T11:15:17.694Z → 2026-12-14T11:15:21.969Z |
| missingFinal | observed | the socket stays open after the audio with no final commit, for up to 60000 ms | the server kept the socket open for 60000 ms after the audio | session.created 1, transcription.delta 40 |  | sess-a3d5ad1e118c6bb5 | 2026-12-14T11:15:21.969Z → 2026-12-14T11:16:26.215Z |
| noStartCommit | observed | audio and a final commit without the starting commit | no transcription.done within 15000 ms; 0 deltas | session.created 1 |  | sess-9eeec7b13a324e3d | 2026-12-14T11:16:26.215Z → 2026-12-14T11:16:45.568Z |
| clientTimeout | expected | a deadline shorter than the audio ends the session during streaming and closes the socket | timed out at 1860 ms, during streaming |  |  |  | 2026-12-14T11:16:45.568Z → 2026-12-14T11:16:47.431Z |
| reverify | expected | verifying the router again passes every step | router-0.tinfoil.sh tinfoilsh/confidential-model-router v0.0.184 949157686c08 |  |  |  | 2026-12-14T11:16:47.431Z → 2026-12-14T11:16:47.946Z |
| policyRefused | expected | a router whose repository is not the preregistered one is refused inside verification, before any socket | The router failed verification: RejectedError: attestation error: verification check rejected inference.tinfoil.sh: The router runs tinfoilsh/confidential-model-router, not the preregistered tinfoilsh |  |  |  | 2026-12-14T11:16:47.946Z → 2026-12-14T11:16:49.983Z |
| attestationRefused | expected | pinning the router to a wrong repository fails the SDK's attestation, before any socket | AttestationError: attestation error: verification error: provenance: verifying bundle: signing identity "https://github.com/tinfoilsh/confidential-model-router/.github/workflows/tinfoil-release-publis |  |  |  | 2026-12-14T11:16:49.983Z → 2026-12-14T11:16:51.545Z |

Billing was not read: the inference key cannot reach Tinfoil's billing API. A Tinfoil account owner can match each session ID and UTC window against `/api/billing/requests`.
