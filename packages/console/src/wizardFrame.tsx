import { useRef } from "react";
import type { ReactNode } from "react";

const creationSteps = ["Name", "Keys", "Request sent"];

function stateOf(index: number, step: number): string {
  if (index < step) {
    return "done";
  }
  if (index === step) {
    return "current";
  }
  return "next";
}

export function WizardFrame({
  step,
  steps = creationSteps,
  onBack,
  children,
}: {
  step: number;
  steps?: string[];
  onBack: (() => void) | undefined;
  children: ReactNode;
}) {
  const firstStep = useRef(step);
  return (
    <div className="setup-wizard">
      <div className="wizard-top">
        <ol className="wizard-steps" aria-label="Steps">
          {steps.map((label, index) => (
            <li
              key={label}
              data-state={stateOf(index, step)}
              aria-current={(index === step && "step") || undefined}
            >
              <span className="wizard-dot" aria-hidden="true" />
              {label}
            </li>
          ))}
        </ol>
        {onBack && (
          <button className="text-button" onClick={onBack}>
            Back
          </button>
        )}
      </div>
      <div
        className="wizard-body"
        key={step}
        data-step-change={(step !== firstStep.current && "true") || undefined}
      >
        {children}
      </div>
    </div>
  );
}
