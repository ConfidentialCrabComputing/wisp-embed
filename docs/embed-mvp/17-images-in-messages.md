# 17: Images in messages

**What to build:** an End User attaches screenshots or invoices to a message and the assistant reads them. The SDK accepts JPEG, PNG and WEBP and refuses other formats. By default an image is at most 2 MB and a message holds at most 5; both are settings of the Assistant, and the service enforces them too. Text in a user message is at most 16 KB. Images are stored encrypted in the same database and come back in history. A model request carries the images of the last 5 messages that have images; older ones are replaced by a note with their time. When the Assistant's model does not read images, the SDK reports that in its capabilities so the Organization can hide the attach button.

**Blocked by:** 12 (Stored Conversations and End User history).

**Status:** ready-for-agent

- [ ] SDK test: a message with an image reaches the fake model as an image part, and comes back in history.
- [ ] Wrong format, oversize, too many images and text over 16 KB are refused by the SDK and by the service.
- [ ] Only the last 5 messages with images carry images in the request. Older ones become a note with their time.
- [ ] SDK capabilities report image support according to the Assistant's model.
