export type SetupPart = "space" | "device" | "assistants" | "content" | "link";

const labels: Record<SetupPart, string> = {
  space: "Your space at Wisp",
  device: "Your fingerprint, your face or your device code",
  assistants: "Your two assistants",
  content: "The pages and the products of your shop",
  link: "The link with your shop",
};

/** Says what is done and what is going on. Every line is there from the start, so nothing moves. */
export function SetupProgress({ parts, current }: { parts: SetupPart[]; current: SetupPart }) {
  const reached = parts.indexOf(current);
  const stateOf = (index: number) => {
    if (index < reached) {
      return "done";
    }
    if (index === reached) {
      return "current";
    }
    return "next";
  };
  return (
    <ol className="setup-progress" aria-label="Setting up">
      {parts.map((part, index) => (
        <li key={part} data-state={stateOf(index)} aria-current={(index === reached && "step") || undefined}>
          <span aria-hidden="true">{(index < reached && "✓") || ""}</span>
          {labels[part]}
        </li>
      ))}
    </ol>
  );
}
