import type { ReactNode } from "react";

export function NeedsPublic({ onCreatePublic, children }: { onCreatePublic: () => void; children?: ReactNode }) {
  return (
    <>
      <section className="state-banner" data-tone="info" aria-label="Public Assistant needed">
        <div>
          <h2>This one is for people who sign in</h2>
          <p>Your own server connects it to your product. To put a chat on a website with one script, create an Assistant for visitors: it has its own instructions, files and limits.</p>
        </div>
        <button type="button" className="outline-button" onClick={onCreatePublic}>
          Create one for visitors
        </button>
      </section>
      {children}
    </>
  );
}
