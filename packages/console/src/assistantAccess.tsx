import type { AccessMode } from "./assistantForm.js";
import { ChoiceTiles } from "./methodTiles.js";
import type { Choice } from "./methodTiles.js";

const accessChoices: Choice<AccessMode>[] = [
  {
    key: "noBackend",
    title: "Visitors of a website",
    detail: "They do not sign in, and you need no server. One script puts it on the site.",
  },
  {
    key: "endUser",
    title: "People who sign in to your product",
    detail: "Your server says who they are, with an API key. They find their conversations on every device.",
  },
  {
    key: "browserKey",
    title: "People who sign in, one history per browser",
    detail: "Your server says who they are. A conversation opens only in the browser that started it.",
  },
];

const readers: Record<AccessMode, string[]> = {
  noBackend: [
    "Only the browser that wrote it. Another browser or device starts with an empty history.",
    "So anyone who uses that same browser can read it, and so can any script on your site.",
    "When a visitor clears the data of the site, nobody can get the conversation back.",
    "Other websites cannot show this Assistant, but a program can still call it. Only your spending limits cap what that costs.",
  ],
  browserKey: [
    "Only the browser that wrote it. The same person starts with an empty history on another browser.",
    "The key proves a browser, not a person: anyone who uses that browser while the person is signed in can read it, and so can any script on the page.",
    "When a person clears the data of the site, the old conversation stays, unread, until its time is over or your server erases it.",
    "Limits, usage, search and erasure still count by person, across all their browsers.",
    "For your developers: the page creates the client with getSessionToken and browserKey: true. Without it, it is refused with browserKeyRequired.",
  ],
  endUser: ["The person your server names, on every device where it names them.", "Your server can also list and erase the conversations of a person, with an API key."],
};

export function ConversationReaders({ access }: { access: AccessMode }) {
  return (
    <section className="info-panel" aria-label="Who can read a conversation">
      <h3>Who can read a conversation?</h3>
      <ul>
        {readers[access].map((line) => (
          <li key={line}>{line}</li>
        ))}
        <li>Nobody can read conversations in this Console.</li>
      </ul>
    </section>
  );
}

export function AccessSummary({ access }: { access: AccessMode }) {
  const chosen = accessChoices.find((choice) => choice.key === access);
  return (
    <section className="page-section" aria-label="Who it is for">
      <h2>Who it is for</h2>
      <p>
        <strong>{chosen?.title}.</strong> {chosen?.detail} This was set at creation and cannot change.
      </p>
    </section>
  );
}

export function AccessField({ access, error, onChange }: { access: AccessMode; error: string | undefined; onChange: (access: AccessMode) => void }) {
  return (
    <section className="page-section" aria-label="Who it is for">
      <h2>Who is it for?</h2>
      <ChoiceTiles label="Who it is for" choices={accessChoices} value={access} onChange={onChange} />
      <p className="field-hint">You cannot change this later.</p>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {access === "noBackend" && (
        <p className="field-hint">
          It needs its spending limits and the address of the site, below. It starts paused: turn it on in Install once you have checked its answers.
        </p>
      )}
    </section>
  );
}
