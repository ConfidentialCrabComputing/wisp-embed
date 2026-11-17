# 06: Dictation evaluation and latency measurement

**What to build:** a rerunnable evaluation that chooses the service's single transcription model. The data set belongs to Wisp: a few dozen recorded clips in English, Russian, German, French, Spanish and one non-European language, using phrases from the same invented SaaS dashboard as the chat evaluation, including entity names and amounts. Clips are scored on word error rate. A model passes when it is within a threshold of the best model on the set. The run also measures latency through wisp-proxy: a 15-second clip must come back as text in under 2 seconds. If Whisper large v3 misses that bar, or fails on Russian, the next model is measured.

**Blocked by:** 05 (wisp-proxy: transcription route).

**Status:** ready-for-agent

- [ ] Clips, transcripts and results are committed beside the chat evaluation.
- [ ] One command runs the evaluation against the proxy's transcription route for a given model.
- [ ] WER per language and latency for the 15-second clip are reported.
- [ ] A written outcome confirms or replaces the default model, and states explicitly whether Russian is covered.
- [ ] Not a CI gate.
