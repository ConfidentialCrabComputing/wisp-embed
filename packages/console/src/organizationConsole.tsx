import type { ManagementClient } from "@usewisp/embed-sdk/managementClient";
import { useEffect, useState } from "react";
import { APIKeysScreen } from "./apiKeysScreen.js";
import type { Route } from "./consoleRoutes.js";
import { createManagementAPI } from "./managementAPI.js";
import type { CreatedAPIKey, ManagementAPI } from "./managementAPI.js";
import { OrganizationWorkspace } from "./organizationWorkspace.js";
import { UsageScreen } from "./usageScreen.js";

export interface OrganizationConsoleProps {
  createClient: () => ManagementClient;
  route: Route;
  navigate: (route: Route) => void;
  memberName?: (userID: string) => string;
  createdKey: CreatedAPIKey | undefined;
  onSecret: (created: CreatedAPIKey | undefined) => void;
}

export function OrganizationConsole({
  createClient,
  route,
  navigate,
  memberName,
  createdKey,
  onSecret,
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
        <APIKeysScreen
          api={api}
          created={createdKey}
          onSecret={onSecret}
          memberName={memberName}
        />
      )}
      {route.view === "usage" && <UsageScreen api={api} />}
      <div hidden={!assistants} className="console-view">
        <OrganizationWorkspace api={api} route={route} navigate={navigate} />
      </div>
    </>
  );
}
