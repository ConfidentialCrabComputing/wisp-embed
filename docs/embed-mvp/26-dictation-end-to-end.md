# 26: Dictation end to end

**What to build:** an End User dictates instead of typing. When the Assistant has dictation on, the SDK requests the microphone only when dictation starts. It records and exposes the recording state and an input level, with no text while recording. When the End User stops, it sends the whole clip as the browser recorded it (webm/opus or mp4) in one encrypted request under the Session Token. The service does not decode the clip; it passes it to the proxy's transcription route with the service's single configured transcription model, and returns the text. The text lands in the Organization's input field, and the End User sends it. The SDK refuses clips shorter than 0.5 seconds, and both sides refuse clips longer than 2 minutes. Only one dictation runs at a time per End User, with no queue. Load refusals from the proxy or provider come back as `busy` with a retry time. Dictated seconds go into the usage ledger. Audio is never stored or logged. There is no fallback provider: if it is down, dictation fails and the End User types.

**Blocked by:** 06 (wisp-proxy: transcription route), 12 (Session Tokens), 19 (Limits and usage ledger).

**Status:** ready-for-agent

- [ ] SDK test with a recorded clip and a faked proxy: the text comes back.
- [ ] The SDK's state and level observable is exposed.
- [ ] Dictation on an Assistant with it off is refused.
- [ ] A clip under 0.5 seconds is refused by the SDK. Over 2 minutes is refused by both.
- [ ] A second concurrent dictation by the same End User is refused.
- [ ] A proxy load refusal yields `busy` with a retry time.
- [ ] Dictated seconds appear in the ledger per Organization, Assistant and End User.
- [ ] No audio or transcript in the database or logs.
- [ ] The transcription model is a single service setting.
