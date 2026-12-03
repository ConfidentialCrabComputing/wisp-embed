import { useCopy } from "./clipboard.js";

function firstGrapheme(text: string): string {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const part of segmenter.segment(text)) {
    return part.segment;
  }
  return "";
}

export function initialsOf(name: string, email: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return firstGrapheme(email).toUpperCase() || "?";
  }
  let initials = firstGrapheme(words[0] ?? "");
  if (words.length > 1) {
    initials += firstGrapheme(words[words.length - 1] ?? "");
  }
  return initials.toUpperCase();
}

function CopyableID({ userID }: { userID: string }) {
  const { label, copy } = useCopy(userID);
  return (
    <button
      type="button"
      className="member-id"
      title="Copy user ID"
      aria-label={`Copy ${userID}`}
      onClick={() => void copy()}
    >
      <code>{userID}</code>
      {label !== "Copy" && <span className="member-id-state">{label}</span>}
    </button>
  );
}

export function MemberUserCell({
  name,
  email,
  userID,
  currentUser,
}: {
  name: string;
  email: string;
  userID?: string;
  currentUser: boolean;
}) {
  const shown = name || email || "Member";
  return (
    <div className="member-user">
      <span className="member-initials" aria-hidden="true">
        {initialsOf(name, email)}
      </span>
      <span className="member-identity">
        <span className="member-name-row">
          <span className="member-name" title={shown}>
            {shown}
          </span>
          {currentUser && <span className="you-tag">You</span>}
        </span>
        {name && email && (
          <span className="member-email" title={email}>
            {email}
          </span>
        )}
        {userID && <CopyableID userID={userID} />}
      </span>
    </div>
  );
}
