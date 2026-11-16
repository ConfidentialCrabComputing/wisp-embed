# 25: Knowledge Base retrieval in the Turn

**What to build:** End Users get answers from the Organization's documentation. On first use, an instance loads an Assistant's Knowledge Base, decrypts it, and holds passages and vectors in memory. Every Turn checks the stored revision with one light query and reloads on a difference, so a Console change reaches every instance without other machinery. Retrieval runs on every user message, with the last two user messages as the query. Vectors are compared in memory one by one, and passages that pass the Runtime's relative cutoff are added to the request tail as reference material. When none pass, nothing is added. There is no retrieval tool and nothing is searched in the database. Known ceiling: tens of thousands of passages; beyond that the path is an index held inside the enclave.

**Blocked by:** 24 (Knowledge Base ingestion), 17 (Request assembly).

**Status:** ready-for-agent

- [ ] SDK test: a question matching a document's passage results in that passage in the fake model's request tail.
- [ ] A follow-up ("and for refunds?") still retrieves, thanks to the two-message query.
- [ ] An unrelated question adds no passages.
- [ ] After a file is uploaded, the next Turn on an already-warm instance uses it.
- [ ] Retrieved passages are in the tail and leave the shared prefix unchanged.
