# 05: wisp-proxy: transcription route

**What to build:** wisp-proxy gains `POST /v1/audio/transcriptions`, which is OpenAI-compatible and has one adapter per provider in the style of the image generation adapter (see ADR 0003). The first adapter is Whisper large v3 on RedPill (`openai/whisper-large-v3`, served by near-ai). The proxy verifies the provider's TEE the way it does for chat; on RedPill that means checking the per-response receipt (`X-Receipt-Id`) against RedPill's attestation endpoints. Settle in this work how this check relates to the proxy's current RedPill check. Audio is metered by the second, and the response returns the seconds and the cost with the text.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] A webm/opus or mp4 clip sent with an ordinary end-user JWT, as the proxy accepts today, returns its text, the seconds and the cost.
- [ ] A response whose receipt fails verification is refused and its text is not returned.
- [ ] When the provider refuses because of load, the proxy returns a distinguishable "busy" error with a retry time.
- [ ] Audio and transcripts never appear in logs.
- [ ] Covered in the proxy's existing test style, with the provider faked.
