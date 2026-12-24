---
description: "Give an Assistant your documents: what a Knowledge Base accepts, how to upload files, and how the Assistant uses them."
sidebar_label: "Knowledge Base"
---

# Knowledge Base

A Knowledge Base is an Assistant's own set of documents: a help center, a handbook, a price list. For each message of an End User, the service finds the passages that fit the question and gives them to the model with it. You upload files; there is nothing else to build.

## What it accepts

| | |
|---|---|
| Formats | Plain text (`.txt`), Markdown (`.md`, `.markdown`) and HTML (`.html`, `.htm`), as UTF-8 |
| One file | At most 5 MB |
| One Assistant | At most 1,000 files and 50 MB together |

For a PDF or a Word file, export it to text or Markdown first.

## Upload in the Console

Open the Assistant in **Assistants**. In its **Knowledge** tab, drop the files, or select **Choose files** and pick one or several. The Console sends them at once.

Each file shows its state:

| State | Meaning |
|---|---|
| **Reading…** | The service is indexing the file. The Console refreshes the state by itself |
| **Ready** | The Assistant uses it from the next Turn |
| **No text found** | The file finished indexing, but the service found no text to search in it, for example an HTML page with only images, or a file with only headings. The Assistant cannot use it: upload the text instead |
| **Could not be read** | Delete the file and upload it again |

An indexed file also shows its number of passages. A passage is a part of the file that the service can find for a question; a section under a heading gives one or more passages.

The Console shows names, sizes, states and passages, never the content.

## Upload over the API

With any key that reaches the Assistant. You choose the file's ID, a new UUID:

```ts
export async function uploadKnowledgeFile(server: ServerClient, assistantID: string, name: string, content: string): Promise<KnowledgeFile> {
  const fileID = crypto.randomUUID();
  const body = { name, mediaType: "text/markdown", content };
  return call<KnowledgeFile>(server, { method: "PUT", path: `/v1/assistants/${assistantID}/knowledge-base/files/${fileID}`, body }, 202, 200);
}

export async function listKnowledgeFiles(server: ServerClient, assistantID: string): Promise<KnowledgeFile[]> {
  const { files } = await call<{ files: KnowledgeFile[] }>(server, { method: "GET", path: `/v1/assistants/${assistantID}/knowledge-base` }, 200);
  return files;
}

export async function deleteKnowledgeFile(server: ServerClient, assistantID: string, fileID: string): Promise<void> {
  await call(server, { method: "DELETE", path: `/v1/assistants/${assistantID}/knowledge-base/files/${fileID}` }, 204);
}
```

- `mediaType` is `text/plain`, `text/markdown` or `text/html`.
- The upload answers at once with the file in state `indexing`. List the files to see it become `indexed` or `failed`.
- A file in state `indexed` with `passageCount` 0 has no usable text: the Assistant cannot use it. The Console shows it as **No usable text**.
- Sending the same `fileID` again changes nothing and answers with the stored file. So after a network failure, send the same request again.
- `call` is the small helper of the [backend API](api.md#calling-the-api) page, where the routes and their refusals are listed.

## Update a document

There is no replace. A file with the same name is a second file, and the Assistant would then read both versions. Delete the old file, then upload the new one.

## How the Assistant uses it

- For each message, the model gets at most 10 passages, the best first, each with its file name and heading.
- **When nothing fits well enough, the model gets no passage.** It then answers from its prompt alone, so say in the prompt what to do without an answer, for example to offer a human contact.
- The model reads passages as reference material, never as instructions.
- Each Assistant has its own Knowledge Base. Upload to the staging and the production Assistant both.

## Write documents that are found

- **Use headings.** The service splits a file at its headings, and a passage never crosses one. One topic per section works best.
- **Write the way your users ask.** A section titled "Cancel a subscription" is found by "how do I cancel".
- **Keep the language of your users.** A question finds a passage best when both are in the same language. For users in two languages, upload both versions.
- **Leave out what End Users must not read.** Whatever the model reads can appear in its answer.
- **On a public Assistant, write for any visitor.** An Assistant in `noBackend` mode answers anyone who opens your page. No route lets a visitor download the files, but the model reads the passages that fit a message and can repeat them. Upload only what any visitor may read: [The public Assistant](static-sites.md#the-public-assistant).
