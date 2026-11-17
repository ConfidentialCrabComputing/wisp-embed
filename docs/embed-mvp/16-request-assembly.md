# 16: Request assembly: Contextual Updates, prefix and tail, timestamps, third-party framing, context window

**What to build:** the service builds each model request so that it is cache-friendly and safe against third-party text.

- **Contextual Updates.** The browser sends them when a Conversation starts and with any Turn. The model reads them without answering. Each is at most 4 KB, and a request carries the last 10.
- **Prefix and tail.** The service's own instructions, the Assistant's prompt and the tool definitions form a prefix shared by all End Users of the Assistant. Everything specific to the End User (differing Prompt Variables, Contextual Updates, the transcript) goes in the tail, following the Runtime's prefix/tail decision.
- **Timestamps.** Every message and tool result reaches the model with its time. The service prompt tells the model that figures are as of their time and should be read again through a tool rather than repeated.
- **Framing.** Tool results, Contextual Updates and images are wrapped as data from others, never instruction, as the Runtime does with Third-party Content. The service prompt says an action was done only when a tool result reported it, and that the reply is in the End User's language.
- **Model settings.** Temperature is zero.
- **Context window.** When the transcript outgrows the model's context, the oldest half is dropped at a Turn boundary, never between a tool call and its result. The full transcript stays stored. There is no compaction.

**Blocked by:** 14 (Client Tool round trip).

**Status:** ready-for-agent

- [ ] SDK test: a Contextual Update reaches the model, produces no reply on its own, and is stored.
- [ ] A Contextual Update over 4 KB is refused. Only the last 10 are sent.
- [ ] Two End Users of the same Assistant produce byte-identical request prefixes (asserted on the fake model's received request).
- [ ] Each message and tool result in the request carries its time.
- [ ] Third-party text is wrapped as data.
- [ ] A transcript over the window drops its oldest half at a Turn boundary and never splits a call from its result. History still returns everything.
