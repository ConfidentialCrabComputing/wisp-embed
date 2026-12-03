import { SignOutButton } from "./organizationPicker.js";
import type { ReactNode } from "react";

export function SetupState({
  title,
  heading,
  lead,
  children,
}: {
  title: string;
  heading?: ReactNode;
  lead: string;
  children: ReactNode;
}) {
  return (
    <section className="setup-state" aria-label={title}>
      <div className="setup-heading">
        <h1>{heading ?? title}</h1>
        <p>{lead}</p>
      </div>
      {children}
      <SignOutButton />
    </section>
  );
}
