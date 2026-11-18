# 08: Walking skeleton: one streamed Turn from SDK to model and back

**What to build:** the first end-to-end path through the new `wisp-embed` repo. The repo holds the service, the framework-free SDK core and room for the Console, and imports nothing from the Runtime at run time. One Assistant is preconfigured with a fixed prompt. The SDK core sends a user message. The service builds the model request, calls the model through wisp-proxy with an ordinary end-user JWT, as the proxy works today (a fake model in tests, reused from wisp-agent's fakes). The service credential replaces the JWT in ticket 29, and answers with a server-sent event stream: sequence-numbered text deltas and one terminal event, `completed` or `failed`. A Turn runs for at most `TURN_MAX`, 5 minutes, counted by the service from the moment it accepts the Turn. When it passes, the service stops the Turn: it aborts the model call and ends the stream the way it ends it when the model call fails, with `failed`. What later tickets add to a Turn comes under the same deadline: the service stores what the Turn has produced so far as it does for a Turn whose model call failed (ticket 12), and drops the note of the running Turn (ticket 32). Every database call a Turn makes has a timeout, well under `TURN_MAX` (the number is the implementer's), and a store that timed out is a store that failed. The service keeps no state in memory between Turns, and this skeleton has no persistence. A real PostgreSQL is wired into the test harness from the start. This ticket also lays down the main test seam: the SDK against the in-process service with a fake model and real PostgreSQL. The `/v1` event vocabulary of wisp-agent is the starting point for the stream.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] An SDK-level test sends a message and observes the streamed deltas and a `completed` terminal event.
- [ ] A model failure yields a `failed` terminal event.
- [ ] Events carry increasing sequence numbers.
- [ ] Logs, metrics and traces carry no message content, enforced by a test that inspects log output for a sent marker string.
- [ ] Paths and headers carry only opaque ids.
- [ ] The service starts against a configured wisp-proxy URL and end-user JWT.
