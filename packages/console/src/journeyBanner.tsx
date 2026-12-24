import { cancelledAddress, forgetSiteRequest, hostOf, openAddress } from "./connectRequest.js";
import type { SiteRequest } from "./connectRequest.js";
import "./connect.css";

/** Where the person is: before the Connect or Disconnect screen, or on another screen of the Console. */
export type JourneyStep = "signIn" | "setUp" | "approval" | "elsewhere";

const connectSteps: Record<Exclude<JourneyStep, "elsewhere">, { number: number; now: string; next: string }> = {
  signIn: { number: 1, now: "Sign in, or create your account.", next: "Next: your company at Wisp, then your shop. What is already done is skipped." },
  setUp: { number: 2, now: "Set up your company at Wisp.", next: "Next: Wisp approves it, then you connect your shop." },
  approval: { number: 3, now: "Wait for the approval.", next: "Next: you connect your shop. That page opens by itself." },
};
const connectStepCount = 4;
const quickSignIn = { number: 1, now: "Sign in, or create your account.", next: "Next: one button sets up your shop." };
const quickStepCount = 2;

const disconnectText: Record<JourneyStep, string> = {
  signIn: "Sign in first. Then you confirm, and you go back to your shop.",
  setUp: "Open the Organization that your shop is connected to. Then you confirm.",
  approval: "Your access waits for an approval. Then you confirm.",
  elsewhere: "Your shop is not disconnected yet.",
};

function Progress({ step, isQuick }: { step: Exclude<JourneyStep, "elsewhere">; isQuick: boolean }) {
  let [{ number, now, next }, count] = [connectSteps[step], connectStepCount];
  if (isQuick && step === "signIn") {
    [{ number, now, next }, count] = [quickSignIn, quickStepCount];
  }
  return (
    <>
      <p>
        <strong>
          Step {number} of {count}. {now}
        </strong>{" "}
        {next}
      </p>
      <div className="journey-bar" aria-hidden="true">
        {Array.from({ length: count }, (_, index) => (
          <i key={index} data-reached={index < number || undefined} />
        ))}
      </div>
    </>
  );
}

/*
 * Names the shop that waits, on every screen that a person crosses before
 * the Connect or the Disconnect screen, with the step and the way back.
 */
export function JourneyBanner({ asked, step, isQuick = false, onContinue, leave = openAddress }: { asked: SiteRequest; step: JourneyStep; isQuick?: boolean; onContinue?: () => void; leave?: (address: string) => void }) {
  const { request, kind } = asked;
  let verb = "connecting";
  let again = "Continue connecting";
  if (kind === "disconnect") {
    verb = "disconnecting";
    again = "Continue disconnecting";
  }
  return (
    <aside className="journey-banner" aria-label="Your shop">
      <div className="journey-text">
        <h2>
          You are {verb} {request.siteName} <span>{hostOf(request.siteOrigin)}</span>
        </h2>
        {kind === "connect" && step !== "elsewhere" && <Progress step={step} isQuick={isQuick} />}
        {kind === "connect" && step === "elsewhere" && <p>Your shop is not connected yet.</p>}
        {kind === "disconnect" && <p>{disconnectText[step]}</p>}
      </div>
      <div className="journey-actions">
        {onContinue && (
          <button type="button" className="cta-button" onClick={onContinue}>
            {again}
          </button>
        )}
        <button
          type="button"
          className="outline-button"
          onClick={() => {
            forgetSiteRequest();
            leave(cancelledAddress(request.returnURL));
          }}
        >
          Cancel and go back
        </button>
      </div>
    </aside>
  );
}
