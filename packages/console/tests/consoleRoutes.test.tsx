import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRoute } from "../src/consoleRoutes.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Probe({ organizationID }: { organizationID: string | undefined }) {
  const [route] = useRoute(organizationID);
  return <p>{route.view}</p>;
}

function location(): string {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

describe("the Organization of a Knowledge Base path", () => {
  it("replaces another Organization's path once, keeping search and hash", () => {
    window.history.replaceState({ organizationID: "org_A" }, "", "/assistants/a1/knowledge-base?x=1#/state");
    const replace = vi.spyOn(window.history, "replaceState");
    const view = render(<Probe organizationID="org_B" />);
    expect(screen.getByText("assistants")).toBeTruthy();
    view.rerender(<Probe organizationID="org_B" />);
    view.rerender(<Probe organizationID="org_B" />);
    expect(location()).toBe("/assistants?x=1#/state");
    expect(window.history.state).toEqual({ organizationID: "org_B" });
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("claims a path without an Organization for the active one, and waits while none is active", () => {
    window.history.replaceState(null, "", "/assistants/a1/knowledge-base");
    const view = render(<Probe organizationID={undefined} />);
    expect(window.history.state).toBeNull();
    view.rerender(<Probe organizationID="org_A" />);
    expect(screen.getByText("knowledgeBase")).toBeTruthy();
    expect(window.history.state).toEqual({ organizationID: "org_A" });
    view.rerender(<Probe organizationID="org_A" />);
    expect(location()).toBe("/assistants/a1/knowledge-base");
  });
});
