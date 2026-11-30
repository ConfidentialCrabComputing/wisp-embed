import { useEffect, useState } from "react";
import type { MessageImage } from "@usewisp/embed-react/conversationStore";
import { useConversationControls } from "@usewisp/embed-react/useConversationControls";

function kilobytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function StoredImage({
  image,
}: {
  image: MessageImage & { sequence: number };
}) {
  const { readImage } = useConversationControls();
  const [url, setURL] = useState<string>();
  const [failed, setFailed] = useState(false);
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
      () => setFailed(current),
    );
    return () => {
      current = false;
      if (created) {
        URL.revokeObjectURL(created);
      }
    };
  }, [readImage, image.sequence, image.position]);
  if (url) {
    return (
      <img className="wisp-message-image" src={url} alt="Attached image" />
    );
  }
  if (failed) {
    return <span className="wisp-image-chip">Image unavailable</span>;
  }
  return <span className="wisp-image-chip">Loading image…</span>;
}

export function MessageImages({ images }: { images: MessageImage[] }) {
  if (images.length === 0) {
    return null;
  }
  return (
    <div className="wisp-message-images">
      {images.map((image) => {
        const { sequence } = image;
        if (sequence === undefined) {
          return (
            <span key={image.position} className="wisp-image-chip">
              Image · {kilobytes(image.byteLength)}
            </span>
          );
        }
        return (
          <StoredImage
            key={`${sequence}-${image.position}`}
            image={{ ...image, sequence }}
          />
        );
      })}
    </div>
  );
}
