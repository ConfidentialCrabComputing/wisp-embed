import type { ReactNode } from "react";
import type { AccessMode } from "./assistantForm.js";
import { ChoiceTiles } from "./methodTiles.js";
import type { Choice } from "./methodTiles.js";

const accessChoices: Choice<AccessMode>[] = [
  {
    key: "endUser",
    title: "Your backend signs in End Users",
    detail: "Your server mints each End User's Session Token with an API key. History follows the End User ID you give.",
  },
  {
    key: "browserKey",
    title: "Your backend, and one history per browser",
    detail: "Your server mints Session Tokens as above. A Conversation opens only in the browser whose key created it, even with a new token for the same End User.",
  },
  {
    key: "noBackend",
    title: "No backend: a static site",
    detail: "The page proves a key it keeps in the browser. Anyone on an allowed origin can start Turns within the budgets.",
  },
];

export function NoBackendNotes() {
  return (
    <ul className="access-notes" aria-label="Without a backend">
      <li>
        History stays on the device: the Browser Key lives in this browser
        profile, so another browser or device starts a new history.
      </li>
      <li>
        Anyone who uses the same browser profile and opens the site reads its
        Conversations, and so can any script that runs on an allowed origin.
      </li>
      <li>
        Clearing the site&apos;s data loses the key, and with it the way back
        to the stored history, which nobody can recover.
      </li>
      <li>
        Allowed origins stop other sites&apos; pages in honest browsers, not
        scripts that call the service directly. Only the daily, monthly and
        concurrency budgets cap what the Assistant spends.
      </li>
    </ul>
  );
}

export function BrowserKeyNotes() {
  return (
    <ul className="access-notes" aria-label="With a Browser Key">
      <li>
        Each browser profile keeps a key, and the Conversations it creates
        open only there: a token your backend mints for the same End User in
        another browser starts an empty history.
      </li>
      <li>
        The page must create the client with getSessionToken and browserKey:
        true. An older integration is refused with browserKeyRequired.
      </li>
      <li>
        Usage, limits, metadata search and erasure still count by End User,
        across all their browsers.
      </li>
      <li>
        The key proves a browser, not a person: anyone who uses that browser
        profile while signed in as the End User, and any script on the page,
        reads its Conversations. Clearing the site&apos;s data starts an empty
        history in that browser; the old one stays until Retention deletes it or
        the backend erases it.
      </li>
    </ul>
  );
}

export function AccessField({
  saved,
  access,
  error,
  onChange,
  children,
}: {
  saved: boolean;
  access: AccessMode;
  error: string | undefined;
  onChange: (access: AccessMode) => void;
  children?: ReactNode;
}) {
  return (
    <section className="access-card" aria-label="Access">
      <h3>Access</h3>
      {saved && (
        <p className="access-mode">
          <strong>{accessChoices.find((choice) => choice.key === access)?.title}</strong>
          <span>Set when the Assistant was created. It cannot change.</span>
        </p>
      )}
      {!saved && (
        <ChoiceTiles label="Access" choices={accessChoices} value={access} onChange={onChange} />
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {access === "browserKey" && <BrowserKeyNotes />}
      {access === "noBackend" && <NoBackendNotes />}
      {!saved && access === "noBackend" && (
        <p className="helper-text">
          It needs the three Assistant budgets and an allowed origin, and keeps
          Prompt Variables off. Dictation needs the daily allowance of
          dictation seconds. Images and documents need the daily attachment
          budget, and documents also the cap on concurrent reads. It is created
          with public access suspended: turn it on once you have checked it.
        </p>
      )}
      {children}
    </section>
  );
}
