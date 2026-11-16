# 15: Client Tool round trip

**What to build:** an Assistant defines Client Tools (name, description, JSON Schema parameters, timeout). The model may call them. The stream emits each call (call id, name, arguments) and ends with `tool_results_required`, and nothing waits on the server. In the SDK, the frontend registers a handler by name. The handler receives the arguments and returns a value or throws. The SDK runs the handlers and opens the next Turn carrying their results. A thrown error is sent as an error result, so the model can ask the End User for the missing detail. A result over 32 KB serialized is cut, with a note telling the model to ask for a narrower query. Tool calls and results are stored and come back in history, so the Organization's UI can rebuild its cards. There are no server-side tools of any kind.

**Blocked by:** 13 (Stored Conversations and End User history).

**Status:** ready-for-agent

- [ ] SDK test: the model calls a tool, the handler runs, and the model's final answer uses its result.
- [ ] SDK test: a thrown error reaches the model as an error result.
- [ ] Several tool calls in one Turn are all run and returned together.
- [ ] A result over 32 KB is cut, with the note.
- [ ] A Turn carrying results for calls that are not outstanding is refused.
- [ ] Reading a Conversation returns tool calls with their results.
- [ ] A service restart between `tool_results_required` and the results Turn loses nothing.
