# 32: Turn recovery after `request_rejected`

**What to build:** the Turn rule of section 8.2 of the channel specification (`docs/spec/encrypted-channel.md`), and the message id it needs. An enclave restart or a deploy erases every channel; with this rule an End User who sends a message right after one sees nothing.

**The message id.** The SDK generates an id for every Turn request and sends it with the Turn. The service stores it when it accepts the Turn, not when the Turn ends, so that a read made while the Turn runs already shows it. The Conversation read returns it with what that Turn stored. A Turn that carries Client Tool results in place of a user message carries an id the same way.

**The rule.** After `request_rejected` the SDK reads the Conversation and sends the Turn again when the id is absent, within the bound that section states: at most two sends, the same id on both, and never after a read that did not complete. When the id is there, the SDK carries on from what it read. After `response_lost` it never resends. After `stream_broken` it acts as after `response_lost`: it never resends, and reads the Conversation. A `200` whose body is not an event stream (a captive portal's page) is `stream_broken`.

**The running flag.** The Conversation read returns whether a Turn is running on the Conversation. The service knows through the rule of ticket 12 that only one Turn runs per Conversation. A Turn that no instance is running any more (the enclave restarted mid-Turn) is not reported as running, so the wait below cannot last for ever.

**The wait.** If the read shows the message id and the Turn has ended, the SDK shows what the Turn stored. If it shows the message id and the Turn is running, the SDK reports the Turn as unfinished and reads the Conversation again every 2 seconds until a read no longer says the Turn is running, then shows what is stored. The service ends the wait; the SDK has no timeout for it. A read of the wait that does not complete ends the wait, and the caller gets the error of that read. The wait sends no Turn.

**Blocked by:** 12 (Stored Conversations and End User history), 20 (Encrypted channel implementation).

**Status:** ready-for-agent

- [ ] An SDK test: after an enclave restart the next Turn is delivered once, and the caller is shown no error.
- [ ] A Turn whose two sends are both answered `unknown_channel` is sent exactly twice and ends as `request_rejected`.
- [ ] A Turn whose Conversation read does not complete is not resent and ends as `request_rejected`.
- [ ] After `response_lost` no second send leaves the SDK.
- [ ] The Conversation read returns the message id of each stored Turn.
- [ ] The Conversation read returns whether a Turn is running on the Conversation.
- [ ] A Turn whose stream broke mid-run is shown as unfinished and then with its stored outcome, with no second send.
- [ ] A Turn interrupted by an enclave restart is not reported as running, and the End User can send again.
- [ ] A `200` with a body that is not an event stream yields `stream_broken`, no resend and a Conversation read.
