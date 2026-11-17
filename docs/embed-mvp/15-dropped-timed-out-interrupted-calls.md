# 15: Dropped, timed-out and interrupted Client Tool calls

**What to build:** the SDK handles every way a waiting call can end without a normal result, so the End User is never left with a stale card and the model is never misinformed.

- A user message sent while calls are outstanding closes them. The SDK aborts their handlers through the abort signal. A handler that already did its work may still return within 2 seconds, and that result is sent instead. Otherwise the call is recorded as `cancelled`.
- Each Client Tool's declared timeout is enforced by the SDK. A timed-out call is aborted with the same 2-second grace, and is otherwise reported as `timed_out`.
- After a reload, a closed tab or a dropped connection with calls outstanding, the SDK never runs a handler again. It closes each call as `interrupted`.

The service's own part of the prompt tells the model that after `cancelled`, `timed_out` or `interrupted` it claims neither success nor failure, and either checks with a reading action or asks the End User.

**Blocked by:** 14 (Client Tool round trip).

**Status:** ready-for-agent

- [ ] SDK test: a new message aborts an outstanding handler, and the model sees `cancelled`.
- [ ] SDK test: an aborted handler that returns within 2 seconds has its real result sent.
- [ ] SDK test: a handler exceeding its timeout is aborted and reported as `timed_out`.
- [ ] SDK test: a new SDK instance opening a Conversation with outstanding calls closes them as `interrupted` and never calls the handler.
- [ ] The service prompt carries the no-claim instruction for all three outcomes.
- [ ] A Conversation survives a page reload with nothing lost (SDK test simulating a reload).
