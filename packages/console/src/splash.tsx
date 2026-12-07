import wordmark from "./icons/bc57b.svg";
import { stateOf } from "./wizardFrame.js";

const steps = ["Signing in", "Checking your access", "Loading your Assistants"];

export function Splash({ step }: { step: number }) {
  return (
    <main className="splash" role="status" aria-label="Loading the Console">
      <img className="splash-wordmark" src={wordmark} alt="Wisp" />
      <ol className="splash-steps">
        {steps.map((label, index) => (
          <li key={label} data-state={stateOf(index, step)}>
            {label}
          </li>
        ))}
      </ol>
    </main>
  );
}
