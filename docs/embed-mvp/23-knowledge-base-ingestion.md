# 23: Knowledge Base ingestion

**What to build:** each Assistant has its own Knowledge Base. The Organization's backend uploads, lists and deletes files over the API; the Console uses the same API later. Files are text, Markdown or HTML, at most 5 MB each and 50 MB of text per Assistant. Inside the service a file is reduced to text and split into passages of a few hundred words along headings and paragraphs. Each passage is embedded with multilingual-e5-small on CPU, with the model and its pinning copied from wisp-agent. The file, its passages and their vectors are encrypted under the Organization's key and stored. The Knowledge Base revision goes up, and the file shows as indexed.

**Blocked by:** 09 (Organizations, API keys and the Assistant configuration API), 13 (Encryption at rest).

**Status:** ready-for-agent

- [ ] Uploading a Markdown file shows it as indexing, then indexed, and raises the revision.
- [ ] Other formats, files over 5 MB and uploads exceeding 50 MB per Assistant are refused.
- [ ] Deleting a file removes its passages and vectors and raises the revision.
- [ ] Storage holds ciphertext only for files, passages and vectors.
- [ ] HTML is reduced to text without markup. Splitting follows headings.
