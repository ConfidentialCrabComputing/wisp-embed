import { useEffect, useState } from "react";

export type Route =
  | { view: "assistants" }
  | { view: "instructions"; assistantID: string }
  | { view: "knowledgeBase"; assistantID: string }
  | { view: "appearance"; assistantID: string }
  | { view: "sites"; assistantID: string }
  | { view: "settings"; assistantID: string }
  | { view: "install" }
  | { view: "houseStyle" }
  | { view: "connect" }
  | { view: "disconnect" }
  | { view: "apiKeys" }
  | { view: "usage" }
  | { view: "members" }
  | { view: "enrollmentKey" }
  | { view: "organizations" }
  | { view: "operatorUsage" };

const fixedViews: Record<string, Route> = {
  "/assistants": { view: "assistants" },
  "/install": { view: "install" },
  "/house-style": { view: "houseStyle" },
  "/connect": { view: "connect" },
  "/disconnect": { view: "disconnect" },
  "/api-keys": { view: "apiKeys" },
  "/usage": { view: "usage" },
  "/members": { view: "members" },
  "/enrollment-key": { view: "enrollmentKey" },
  "/organizations": { view: "organizations" },
  "/operator/usage": { view: "operatorUsage" },
};

const operatorViews = new Set<Route["view"]>([
  "organizations",
  "operatorUsage",
  "members",
]);

export function routeFor(route: Route, operator: boolean): Route {
  if (operator && !operatorViews.has(route.view)) {
    return { view: "organizations" };
  }
  if (!operator && operatorViews.has(route.view) && route.view !== "members") {
    return { view: "assistants" };
  }
  return route;
}

export type AssistantView = "instructions" | "knowledgeBase" | "appearance" | "sites" | "settings";

const assistantViews: Record<string, AssistantView> = {
  instructions: "instructions",
  "knowledge-base": "knowledgeBase",
  appearance: "appearance",
  install: "sites",
  settings: "settings",
};

const assistantPattern = /^\/assistants\/([^/]+)\/([^/]+)$/;

/** The Assistant a view is about, or undefined for a view of the whole Organization. */
export function routeAssistantID(route: Route): string | undefined {
  if ("assistantID" in route) {
    return route.assistantID;
  }
  return undefined;
}

export function parseRoute(pathname: string): Route {
  const fixed = fixedViews[pathname];
  if (fixed) {
    return fixed;
  }
  const [, segment, tab = ""] = assistantPattern.exec(pathname) ?? [];
  const view = assistantViews[tab];
  if (!segment || !view) {
    return { view: "assistants" };
  }
  try {
    return { view, assistantID: decodeURIComponent(segment) };
  } catch {
    return { view: "assistants" };
  }
}

export function routePath(route: Route): string {
  if ("assistantID" in route) {
    const tab = Object.keys(assistantViews).find(
      (name) => assistantViews[name] === route.view,
    );
    return `/assistants/${encodeURIComponent(route.assistantID)}/${tab}`;
  }
  return (
    Object.entries(fixedViews).find(
      ([, fixed]) => fixed.view === route.view,
    )?.[0] ?? "/assistants"
  );
}

function currentRoute(): Route {
  const route = parseRoute(window.location.pathname);
  const path = routePath(route);
  if (path !== window.location.pathname) {
    const { search, hash } = window.location;
    window.history.replaceState(
      window.history.state,
      "",
      `${path}${search}${hash}`,
    );
  }
  return route;
}

function routeOwner(): string | undefined {
  const state: unknown = window.history.state;
  if (
    typeof state === "object" &&
    state !== null &&
    "organizationID" in state &&
    typeof state.organizationID === "string"
  ) {
    return state.organizationID;
  }
  return undefined;
}

/**
 * Keeps the Console's view in the URL path with the History API: each
 * navigation pushes a path with the active Organization in history.state,
 * back and forward restore it, and an unknown path is replaced by
 * /assistants. A path of one Assistant without an Organization is claimed by
 * the active one; one of another Organization is replaced by /assistants.
 */
export function useRoute(
  organizationID: string | undefined,
): [Route, (route: Route) => void] {
  const [route, setRoute] = useState(currentRoute);
  useEffect(() => {
    const restore = () => setRoute(currentRoute());
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const owner = routeOwner();
  const bound = Boolean(organizationID) && routeAssistantID(route) !== undefined;
  const foreign = bound && owner !== undefined && owner !== organizationID;
  useEffect(() => {
    if (bound && !owner) {
      window.history.replaceState({ organizationID }, "", window.location.href);
    }
    if (foreign) {
      const { search, hash } = window.location;
      window.history.replaceState({ organizationID }, "", `/assistants${search}${hash}`);
      setRoute({ view: "assistants" });
    }
  }, [organizationID, route]);
  const navigate = (next: Route) => {
    const path = routePath(next);
    if (path !== window.location.pathname) {
      window.history.pushState({ organizationID }, "", path);
    }
    setRoute(next);
  };
  if (foreign) {
    return [{ view: "assistants" }, navigate];
  }
  return [route, navigate];
}
