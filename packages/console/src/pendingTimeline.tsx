import { useEffect } from "react";
import { useSiteRequest } from "./connectRequest.js";
import { formatTime } from "./formatting.js";

function WaitingShop({
  siteName,
  expiresAt,
}: {
  siteName: string;
  expiresAt: number;
}) {
  return (
    <>
      <p className="helper-text">
        A person at Wisp checks each new company by hand. We cannot say how long
        it takes.
      </p>
      <p className="waiting-shop">
        <strong>If you stay on this page,</strong> it looks for the answer by
        itself and goes on with {siteName}. Your shop waits until{" "}
        {formatTime(expiresAt)}.
      </p>
      <p className="waiting-shop">
        <strong>If you leave, or if it takes longer,</strong> go back to your
        shop later and press Connect to Wisp again. What you did here is kept,
        so you go straight to the last step. Keep your key file for it.
      </p>
    </>
  );
}

/*
 * The Organization is linked and waits for Wisp's approval. The page checks
 * again when the person comes back to it, and on Check again; it does not
 * poll while it stays open.
 */
export function PendingTimeline({
  organizationID,
  clerkName,
  onCheckAgain,
}: {
  organizationID: string | undefined;
  clerkName: string;
  onCheckAgain: () => void;
}) {
  const asked = useSiteRequest();
  const connect = (asked?.kind === "connect" && asked) || undefined;
  useEffect(() => {
    function onVisible(): void {
      if (document.visibilityState === "visible") {
        onCheckAgain();
      }
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [onCheckAgain]);

  return (
    <div className="setup-wizard">
      <ol className="created-timeline">
        <li data-state="done">
          <span className="timeline-node" aria-hidden="true" />
          <div>
            <h2>Organization created</h2>
            {organizationID && <code>{organizationID}</code>}
          </div>
        </li>
        <li data-state="done">
          <span className="timeline-node" aria-hidden="true" />
          <div>
            <h2>Linked to {clerkName}</h2>
            <p className="helper-text">You are its first Member.</p>
          </div>
        </li>
        <li data-state="current">
          <span className="timeline-node waiting" aria-hidden="true" />
          <div>
            <h2>Wisp approves it</h2>
            {!connect && (
              <p className="helper-text">
                Wisp compares the key fingerprint you sent with the one it
                received. You have nothing else to do: the Console opens once
                Wisp approves it.
              </p>
            )}
            {connect && (
              <WaitingShop
                siteName={connect.request.siteName}
                expiresAt={connect.expiresAt}
              />
            )}
            <p className="timeline-check">
              Approved already?{" "}
              <button className="text-button" onClick={onCheckAgain}>
                Check again
              </button>
            </p>
          </div>
        </li>
      </ol>
    </div>
  );
}
