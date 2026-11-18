# 32: Turn recovery after `request_rejected`

**What to build:** the Turn rule of section 8.2 of the channel specification (`docs/spec/encrypted-channel.md`), and the message id it needs. An enclave restart or a deploy erases every channel; with this rule an End User who sends a message right after one sees nothing.

**The message id.** The SDK generates an id for every Turn request and sends it with the Turn. The service stores it when it accepts the Turn, not when the Turn ends, so that a read made while the Turn runs already shows it. The Conversation read returns it with what that Turn stored. A Turn that carries Client Tool results in place of a user message carries an id the same way.

**The rule.** After `request_rejected` the SDK reads the Conversation and sends the Turn again when the id is absent, within the bound that section states: at most two sends, the same id on both, and never after a read that did not complete. When the id is there, the SDK carries on from what it read. After `response_lost` it never resends. After `stream_broken` it acts as after `response_lost`: it never resends, and reads the Conversation. A `200` whose body is not an event stream (a captive portal's page) is `stream_broken`.

**The running Turn.** The Conversation read returns the message id of the Turn that is running on the Conversation, when one is; it is an id, not a flag for the Conversation, because the running Turn can be another one (started from another tab of the same End User). The service knows through the rule of ticket 12 that only one Turn runs per Conversation. A Conversation read names a Turn as running only when the instance that answers the read is executing that Turn. The instance takes this from its own memory, never from the database: the database holds the message id and the outcome, and no mark of a running Turn. The instance notes the Turn as running in its memory before it stores the message id, and drops the note only after the Turn's outcome is stored. So a read of that instance never shows the message id of a Turn it is still executing without naming it as running. This is the same fact as the one-Turn rule of ticket 12 uses: one note in memory serves both. A read names a Turn only on a Conversation that is still stored: once the Conversation is deleted, from another tab or in the database, a read names no Turn on it. All this relies on the one instance of ticket 30: a second instance needs this rule looked at again, as it needs the routing of ADR 0001. After a restart the memory is empty: a Turn that no instance is running any more (the enclave restarted mid-Turn) is not reported as running, so the wait below cannot last for ever.

**The wait.** A Turn has ended when no instance is executing it any more: either it ran to its end and its outcome is stored, or the enclave restarted mid-Turn and what is stored for it is partial or nothing. The SDK sees an ended Turn as one whose message id the read shows and does not name as running. If the read shows the message id and the Turn has ended, the SDK shows what the Turn stored, also while another Turn is running on the Conversation. If it shows the message id and names it as the running Turn, the SDK reports the Turn as unfinished and reads the Conversation again every 2 seconds until a read no longer names the SDK's own message id as running, then shows what is stored. A read of the wait that no longer shows the message id at all (the Conversation was deleted from another tab) no longer names it as running either: the wait ends and the SDK shows what is stored. The service ends the wait; the SDK has no timeout for it. A read of the wait that does not complete ends the wait, and the caller gets the error of that read. The wait sends no Turn.

**A read without the message id.** After `response_lost` or `stream_broken`, the first Conversation read, the one the SDK makes right after the error, ends the recovery when it does not show the message id or does not complete: the caller gets `response_lost` or `stream_broken`, the error that led to the read. The SDK does not resend and does not read again.

**Blocked by:** 12 (Stored Conversations and End User history), 20 (Encrypted channel implementation).

**Status:** ready-for-agent

- [ ] An SDK test: after an enclave restart the next Turn is delivered once, and the caller is shown no error.
- [ ] A Turn whose two sends are both answered `unknown_channel` is sent exactly twice and ends as `request_rejected`.
- [ ] A Turn whose Conversation read does not complete is not resent and ends as `request_rejected`.
- [ ] After `response_lost` no second send leaves the SDK.
- [ ] The Conversation read returns the message id of each stored Turn.
- [ ] The Conversation read returns the message id of the Turn that is running on the Conversation, when one is.
- [ ] A Conversation read made while the instance is executing a Turn, at any moment from its acceptance until its outcome is stored, names it as running.
- [ ] The database has no column or row that says a Turn is running; setting or clearing anything in the database, short of deleting the Conversation, does not change which Turn a read names as running.
- [ ] After `response_lost` or `stream_broken`, the first Conversation read, when it does not show the message id or does not complete, gives the caller `response_lost` or `stream_broken` with no second send and no further read.
- [ ] A Turn that has ended is shown with what it stored while another Turn is running on the same Conversation.
- [ ] A Turn whose stream broke mid-run is shown as unfinished and then with its stored outcome, with no second send.
- [ ] A Turn interrupted by an enclave restart is not reported as running, and the End User can send again.
- [ ] A `200` with a body that is not an event stream yields `stream_broken`, no resend and a Conversation read.
