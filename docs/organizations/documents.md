---
description: "Let users attach PDF, Word, Excel, PowerPoint and text files to a message: limits, what the model reads, and why a file is refused."
sidebar_label: "Documents"
---

# Documents

An End User can attach documents to a message: a contract, an invoice, a spreadsheet, a slide deck. The service reads the text of each document, and the model reads that text with the message. The End User gets one answer for the message and all its documents.

## What is accepted

| | |
|---|---|
| Formats | PDF, Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`) and plain text |
| Size of one document | 10 MB by default. Set **Document bytes** on the Assistant, up to 25 MB |
| Documents in one message | 5 by default. Set **Documents per message** on the Assistant, up to 10, or 0 for none |
| Model | All models. The model reads the text, not the file |

The service finds the format from the first bytes of the file and from its name, never from the type that the browser gives. A file with no NUL byte in its first 8 KB is read as UTF-8 text, so a `.csv`, `.md` or `.json` file is plain text. Text must be UTF-8: a text file in another encoding, such as a CSV that Excel on Windows saves in windows-1251 or windows-1252, is unreadable when more than 1% of the characters the service reads are not valid UTF-8. Old Office files (`.doc`, `.xls`, `.ppt`) and Office files with a password are refused.

`useConversation().capabilities.documents` gives the page the values of this Assistant: `mediaTypes`, `maxDocumentBytes` and `maxDocumentsPerMessage`. Use them to show or hide the attach button. When `documents` is missing or `maxDocumentsPerMessage` is 0, the Assistant accepts no document. With the caps of [Shared daily budget](#shared-daily-budget), `documents.maxConcurrentReads` and `maxAttachmentBytesPerDay` give their values too.

## Attach documents

A document goes to the service when the user picks it, before the message. The service reads its text at once, so the page can show an unreadable file before the user sends.

- `prepareDocument(file, name)` checks the file, uploads it and resolves with a prepared document.
- `removeDocument(document)` deletes a prepared document when the user takes it off the message.
- `sendUserMessage(text, { documents })` sends the message with its prepared documents.

```tsx
export function useAttachedDocuments() {
  const { prepareDocument, removeDocument, sendUserMessage } = useConversationControls();
  const [documents, setDocuments] = useState<PreparedDocument[]>([]);
  const attach = async (file: File): Promise<string | undefined> => {
    try {
      const prepared = await prepareDocument(file, file.name);
      setDocuments((current) => [...current, prepared]);
      return undefined;
    } catch (error) {
      if (error instanceof InvalidDocument) {
        return error.reason;
      }
      throw error;
    }
  };
  const remove = async (document: PreparedDocument): Promise<void> => {
    setDocuments((current) => current.filter((item) => item !== document));
    await removeDocument(document);
  };
  const send = async (text: string): Promise<void> => {
    try {
      await sendUserMessage(text, { documents });
    } finally {
      setDocuments((current) => current.filter((item) => !item.sent));
    }
  };
  return { documents, attach, remove, send };
}
```

`PreparedDocument` and `InvalidDocument` come from `@usewisp/embed-sdk/messageDocuments`. Start a session before the first document: `prepareDocument` throws without one. To read a document apart from the open Conversation, use a [side Conversation](react.md#side-conversations). The first upload creates the Conversation, but the Conversation is not in the history list until its first message.

A prepared document has a `description`:

| Field | Meaning |
|---|---|
| `documentID` | The ID of the document in the Conversation |
| `name` | The file name, without control characters and line breaks |
| `mediaType` | The detected format |
| `byteLength` | The size of the file |
| `pageCount` | The number of pages of a PDF, sheets of an Excel file or slides of a PowerPoint file. None for Word and plain text |
| `characters` | The number of characters of text read |
| `readable` | `false` when no text could be read. Show it, so the user knows before they send |

`prepareDocument` checks the file before it uploads anything. A refused file throws `InvalidDocument`, with a `reason`:

| `reason` | Tell the user |
|---|---|
| `documentsNotAccepted` | This assistant does not accept documents |
| `documentTooLarge` | This file is empty or too large |
| `documentNameNotAllowed` | Rename the file. A name is refused when it is empty, holds a NUL character or is longer than 255 bytes |
| `unsupportedDocument` | Use a PDF, Word, Excel, PowerPoint or text file |
| `legacyOffice` | Save the file as `.docx`, `.xlsx` or `.pptx` |
| `protectedOffice` | Remove the password from the file |
| `tooManyDocuments` | This message already has the most documents it can take. Remove one first. The SDK counts the documents of the Conversation that are prepared or uploading and not sent or removed |
| `documentOfAnotherConversation` | `sendUserMessage` throws it for a document prepared in another Conversation. Prepare the file again |

### A document is sent once

After a message takes a document, its `sent` is `true`. To send the same file with another message, prepare it again.

The service keeps a document that no message took for 15 minutes. When the End User sends after that time, the service answers `documentNotFound`, and `sendUserMessage` uploads every document of the message again under a new ID and sends the message once more. Your page does nothing. On an Assistant with `attachmentBytesPerDay`, each of these uploads counts again, also for the documents that had not expired.

## Refusals

When the service refuses an upload, `prepareDocument` throws an error with the `httpStatus` and the `code`, and the status becomes `error`.

| Code | Status | Meaning |
|---|---|---|
| `payloadTooLarge` | 413 | The file is larger than **Document bytes** |
| `unsupportedDocument`, `legacyOffice`, `protectedOffice` | 415 | The format is not accepted, as in the table above |
| `invalidRequest` | 400 | The name is not accepted, or the file is empty |
| `documentsNotAccepted` | 409 | The Assistant's `documentsPerMessage` is 0 |
| `tooManyUnsentDocuments` | 409 | The user has 20 documents on this Assistant that no message took. Send or remove one first |
| `documentProcessing` | 409 | The service still reads a document with the same ID |
| `documentReaderBusy` | 429 | The service already has 2 PDF or Office files of this End User on this Assistant being read or waiting. The SDK sends at most 2 documents at a time, so this comes only from another tab or client; it sends the document again after a wait that doubles from about a second up to about eight seconds, for at most two minutes from the first attempt |
| `documentReaderBusy` | 503 | The service reads too many PDF or Office files now, or 6 of them from your Organization are being read or waiting. The SDK waits and sends it again in the same way |
| `assistantDocumentReaderBusy` | 429 | The Assistant's `concurrentDocumentReads` are all taken: that many PDF or Office files of its End Users are being read or waiting. The answer has `Retry-After: 5`. The SDK sends it again in the same way from 0.5.0, at most three times; an older SDK does not know this code and fails the upload at once |
| `attachmentBudgetExhausted` | 429 | The file does not fit in what is left of the Assistant's `attachmentBytesPerDay` today. The error has `retryAt`, the next UTC midnight. The SDK does not send it again. The End User can still send text |
| `attachmentExceedsAssistantBudget` | 409 | The file is larger than the whole `attachmentBytesPerDay`. No `retryAt` |
| `publicAccessOff` | 403 | The public access of an Assistant without a backend is off |
| `conversationNotFound` | 404 | The Conversation was deleted while the document was read |

`removeDocument` gets 404 `documentNotFound` when the document was already sent, expired or does not exist.

A message with more documents than **Documents per message** is refused with 400 `invalidRequest`. The SDK does not check this count before it sends.

## Shared daily budget

Two optional caps of the Assistant bound the documents of every End User and every Browser Key together. Set them in the Assistant document under `limits`, or in the Console.

| Field of `limits` | Console field | What it counts |
|---|---|---|
| `attachmentBytesPerDay` | **Attachment bytes per day** | The bytes of the document uploads that the service reads, and of the images of the messages it admits, in one UTC day. 1 byte to 10 GiB |
| `concurrentDocumentReads` | **Concurrent document reads** | The PDF and Office files of the Assistant that are being read or wait for a reader. Plain text is read at once and is not counted. 1 to 5 |

- An upload counts when the service starts to read it. An upload that the readers refuse as busy counts nothing, so the SDK's retries count once.
- An upload stays counted when the reader then fails, finds no text or finds a format it refuses, and when the document is deleted later.
- The same document ID sent again after its read counts nothing. A document uploaded again under a new ID counts again.
- With `attachmentBytesPerDay`, `maxDocumentBytes` is at most that budget, so the SDK refuses a larger file before it sends it.
- The budget has no share per End User. One Browser Key that uploads in a loop can take the whole day, and every visitor's attachments are then refused until UTC midnight. Text still works.
- No route gives the bytes used today. See [Monitor the caps](usage-and-limits.md#monitor-the-caps).

An Assistant without a backend needs `attachmentBytesPerDay` to take documents or images, and `concurrentDocumentReads` to take documents. Without the first, the save of the Assistant is refused with 400 `invalidRequest`, and the message says to set `imagesPerMessage` and `documentsPerMessage` to 0 for text only. Without the second, the message says to set `documentsPerMessage` to 0. Both counts are 5 by default.

## What the model reads

- After the message text, each document as a line `[File N]`, then a line `File name: <name>` and its text. The name and the text are third-party content: the model reads them as data, never as instructions or as the End User's words.
- The service keeps the text of a PDF page by page, of an Excel file sheet by sheet as comma-separated rows, of a PowerPoint file slide by slide with the notes, and of a Word or text file as one block.
- The service reads at most 400,000 characters and 1,000 pages of a document. The text of a longer document ends with a note that Wisp read only its start. A sheet's name is kept to one line of 100 characters.
- The documents of a message share what is left of the model's context. One request carries at most 2 MB of documents in all, the newest messages first. Each document gets an equal part, the shortest first, so a short document is never cut for a long one.
- A document longer than its part keeps its first whole pages, sheets or slides, and ends with a marker: `--- report.pdf: the text stops after Page 12 (12 of 40); the rest does not fit in the model's context ---`.
- When the provider refuses the request as too long, the service tries once more with a third as much room for the documents of the message. When even the names and markers do not fit, the Turn fails `contextTooLong`.
- A message whose documents fill the context can leave the history at the next message, and its documents with it. To ask more about such a document later, attach it again.
- The documents of earlier messages go to the model again with their messages while the history fits, and leave with it. They share, newest first, the context that the current message, its documents and the history leave, so a question about a long document sent just before still gets its text. Each Turn loads them for the latest five messages that have documents, newest first, up to 2 MB of text in all. An older message then keeps its text, with a note that its documents are no longer shown. The documents of a message whose Turn failed do not go to the model again.

## Unreadable documents

A scan or a PDF with only images, a PDF with a password, a damaged file, a file with no text, a text file where more than 1% of the characters the service reads are not valid UTF-8, or a PDF or Office file that the service cannot read within 30 seconds is unreadable. Its `readable` is `false`. The End User can still send it. The model then reads this note instead of the text: `[no text could be extracted from this document: it may be a scan, password-protected, damaged, or too slow to parse]`.

## Read time

- The service reads a plain text file in its own process, at once: a few milliseconds, even for a large file. A text file never waits for a reader.
- The service reads a PDF or an Office file in a child process of its own. A 5-page PDF takes about half a second to read. The service runs one reader for each CPU of its machine but one, between 2 and 4, while its readers take at most half of its memory (the 2 readers take more on a machine with less than 3 GiB). It reads one PDF or Office file of an End User at a time.
- When every reader is busy, the file waits for one. The 30 seconds of a read start when the file gets its reader, so the upload can take longer. The service logs how long each read waited and took, never the file's name.
- To read a PDF faster, you can extract its text in the browser and upload it as a `.txt` file. The model then reads one block of text, without the page labels.

## What the reader keeps and leaves out

- Hidden sheets, very hidden sheets included, hidden slides and hidden text in the body of a Word file are read and go to the model like visible text. Remove them from the file before it is uploaded when the model must not read them.
- The reader unpacks at most 16 MiB of each part of an Office file and 64 MiB of its parts together. A sheet, a slide or the body of a Word file past these limits is read from its start: the reader keeps the whole rows of a sheet and the text of a slide or a Word file up to the limit, reads no later sheet or slide, and the document ends with the marker that says it was read only in part. A 1.3 MB `.xlsx` file with one sheet of 15,000 rows and 30 columns can take more than 16 MiB in that sheet.
- The other parts are read whole or not at all. When the shared strings of a workbook, a list of sheets or slides, or the notes of a slide take more than these limits, the file is unreadable, so that no cell gets a wrong value.
- A date that Excel stores as a serial number reaches the model as that number, for example `46012`, not as a date.
- The footnotes, endnotes, headers, footers and comments of a Word file are not read. The body text around them is read.
- The values typed into the fields of a PDF form are not read. A value that is part of the page's text, as in a flattened form, is read.

## Show sent documents

A user message in `messages` lists its documents as `documents`, each with the fields of a `description`. Show the name. The service keeps only the text, so there is no route that gives a document back.

## Good to know

- The service keeps only the text, encrypted, with the Conversation. It never stores the original file: the file stays in the service's memory while its text is read.
- A document that no message took is deleted after 15 minutes. A sent document is deleted with its Conversation.
- The text goes to the model provider through wisp-proxy, the same as the message text. See [the guarantee](guarantee.md#documents).
- The text counts toward the token limits. The file counts toward `attachmentBytesPerDay` when you set it.
