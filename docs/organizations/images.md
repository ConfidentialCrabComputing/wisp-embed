---
description: "Let users attach images to a message: what is accepted, how to send them, why one is refused, and how to show stored images."
sidebar_label: "Images"
---

# Images

An End User can attach images to a message: a screenshot, a photo of a receipt, a scan. The model reads them with the text.

## What is accepted

| | |
|---|---|
| Formats | JPEG, PNG and WEBP |
| Size of one image | 2 MB by default. Set **Image bytes** on the Assistant, up to 10 MB |
| Images in one message | 5 by default. Set **Images per message** on the Assistant, up to 20, or 0 for none |
| Model | One that reads images. The model list says which do |

`useConversation().capabilities.images` gives the page the values of this Assistant: `readable`, `mediaTypes`, `maxImageBytes` and `maxImagesPerMessage`. Use them to show or hide the attach button. With a [shared daily budget](#shared-daily-budget), `maxImageBytes` is at most that budget, and `capabilities.maxAttachmentBytesPerDay` gives it.

## Send images

Pass `File` or `Blob` objects, for example from an `<input type="file">`:

```tsx
export function useSendWithImages(): (text: string, images: File[]) => Promise<string | undefined> {
  const { sendUserMessage } = useConversationControls();
  return async (text, images) => {
    try {
      await sendUserMessage(text, { images });
      return undefined;
    } catch (error) {
      if (error instanceof InvalidMessage) {
        return error.reason;
      }
      throw error;
    }
  };
}
```

The SDK checks every image before it sends anything. A refused message throws `InvalidMessage` (from `@usewisp/embed-sdk/messageImages`), with the `reason` and the index of the image:

| `reason` | Tell the user |
|---|---|
| `imagesNotReadable` | This assistant cannot read images |
| `tooManyImages` | Too many images for one message |
| `imageTypeNotAllowed` | Use a JPEG, PNG or WEBP image |
| `imageTooLarge` | This image is too large |
| `imageTypeMismatch`, `imageTruncated`, `imageMalformed` | This file cannot be read as an image |
| `textTooLong` | The message is too long (the text limit is 16 KB) |

## Shared daily budget

`limits.attachmentBytesPerDay` (**Attachment bytes per day** in the Console) caps the bytes of images and of document uploads of the whole Assistant in one UTC day, for every End User and every Browser Key together. It is optional on an Assistant with a backend. An Assistant without a backend needs it to take images: for text only, set `imagesPerMessage` and `documentsPerMessage` to 0.

- The service counts the decoded bytes of the images of a message when it admits the Turn. A Turn that another limit refuses counts nothing. A message without images is never refused by this budget.
- The budget has no share per End User. One Browser Key can take the whole day, and every visitor's images are then refused until UTC midnight. Text still works.
- No route gives the bytes used today. See [Monitor the caps](usage-and-limits.md#monitor-the-caps).

When the service refuses the images, `sendUserMessage` resolves with `{ status: "failed", reason: "refused", endedBy: "service", code, httpStatus }`. The message is not stored.

| `code` | Status | Meaning | Tell the End User |
|---|---|---|---|
| `attachmentBudgetExhausted` | 429 | The images do not fit in what is left of the budget today. `retryAt` is the next UTC midnight. It is not a `limit`, so keep Send open | Send the text without the images now, or the images after `retryAt` |
| `attachmentExceedsAssistantBudget` | 409 | The images of the message together are larger than the whole budget. No `retryAt` | Send fewer or smaller images |

## Show stored images

A user message in `messages` lists its images as `{ mediaType, byteLength, sequence?, position }`. Read the bytes when you show one:

```tsx
export function StoredImage({ image }: { image: MessageImage & { sequence: number } }) {
  const { readImage } = useConversationControls();
  const [url, setURL] = useState<string>();
  useEffect(() => {
    let created: string | undefined;
    let current = true;
    readImage(image.sequence, image.position).then(
      (blob) => {
        if (current) {
          created = URL.createObjectURL(blob);
          setURL(created);
        }
      },
      () => undefined,
    );
    return () => {
      current = false;
      if (created) {
        URL.revokeObjectURL(created);
      }
    };
  }, [readImage, image.sequence, image.position]);
  return <img src={url} alt="Attached image" />;
}
```

An image has no `sequence` until its message is stored. Until then, show the file that the user picked.

## Good to know

- Images are stored with the Conversation, encrypted, and deleted with it.
- In a long Conversation the model sees only the images of the latest messages. For an older one it reads a note that an image was attached.
- Images count toward the token limits, and toward `attachmentBytesPerDay` when you set it.
