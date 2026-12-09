import { useEffect, useState } from "react";

export type Route =
  | { view: "assistants" }
  | { view: "knowledgeBase"; assistantID: string }
  | { view: "apiKeys" }
  | { view: "usage" }
  | { view: "usageGroups" }
  | { view: "members" }
  | { view: "enrollmentKey" }
  | { view: "organizations" }
  | { view: "operatorUsage" };

const fixedViews: Record<string, Route> = {
  "/assistants": { view: "assistants" },
  "/api-keys": { view: "apiKeys" },
  "/usage": { view: "usage" },
  "/usage-groups": { view: "usageGroups" },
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

const knowledgeBasePattern = /^\/assistants\/([^/]+)\/knowledge-base$/;

export function parseRoute(pathname: string): Route {
  const fixed = fixedViews[pathname];
  if (fixed) {
    return fixed;
  }
  const segment = knowledgeBasePattern.exec(pathname)?.[1];
  if (!segment) {
    return { view: "assistants" };
  }
  try {
    return { view: "knowledgeBase", assistantID: decodeURIComponent(segment) };
  } catch {
    return { view: "assistants" };
  }
}

export function routePath(route: Route): string {
  if (route.view === "knowledgeBase") {
    return `/assistants/${encodeURIComponent(route.assistantID)}/knowledge-base`;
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
 * /assistants. A Knowledge Base path without an Organization is claimed by
 * the active one; a Knowledge Base path of another Organization is replaced
 * by /assistants.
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
  const bound = Boolean(organizationID) && route.view === "knowledgeBase";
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
