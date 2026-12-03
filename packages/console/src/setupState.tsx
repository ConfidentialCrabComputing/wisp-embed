import type { ReactNode } from "react";

export function SetupState({
  title,
  lead,
  children,
}: {
  title: string;
  lead: string;
  children: ReactNode;
}) {
  return (
    <section className="setup-state" aria-label={title}>
      <div className="setup-heading">
        <h1>{title}</h1>
        <p>{lead}</p>
      </div>
      {children}
    </section>
  );
}
