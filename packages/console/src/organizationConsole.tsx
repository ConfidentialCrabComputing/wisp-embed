import type { ManagementClient } from "@usewisp/embed-sdk/managementClient";
import { useEffect, useState } from "react";
import { APIKeysScreen } from "./apiKeysScreen.js";
import type { Route } from "./consoleRoutes.js";
import { createManagementAPI } from "./managementAPI.js";
import type { ManagementAPI } from "./managementAPI.js";
import { OrganizationWorkspace } from "./organizationWorkspace.js";
import { UsageScreen } from "./usageScreen.js";

export interface OrganizationConsoleProps {
  createClient: () => ManagementClient;
  route: Route;
  navigate: (route: Route) => void;
  memberName?: (userID: string) => string;
}

export function OrganizationConsole({
  createClient,
  route,
  navigate,
  memberName,
}: OrganizationConsoleProps) {
  const [api, setAPI] = useState<ManagementAPI>();
  useEffect(() => {
    const client = createClient();
    setAPI(createManagementAPI(client));
    return () => client.close();
  }, []);
  if (!api) {
    return null;
  }
  const assistants =
    route.view === "assistants" || route.view === "knowledgeBase";
  return (
    <>
      {route.view === "apiKeys" && (
        <APIKeysScreen api={api} memberName={memberName} />
      )}
      {route.view === "usage" && <UsageScreen api={api} />}
      <div hidden={!assistants} className="console-view">
        <OrganizationWorkspace api={api} route={route} navigate={navigate} />
      </div>
    </>
  );
}
