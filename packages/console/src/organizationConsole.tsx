import type { ManagementClient } from "@usewisp/embed-sdk/managementClient";
import { useEffect, useState } from "react";
import { accessRefusal } from "./accessRefusal.js";
import type { AccessRefusal } from "./accessRefusal.js";
import { APIKeysScreen } from "./apiKeysScreen.js";
import type { Route } from "./consoleRoutes.js";
import { EnrollmentKeyScreen } from "./enrollmentKeyScreen.js";
import { MembersScreen } from "./membersScreen.js";
import { createManagementAPI } from "./managementAPI.js";
import type { ManagementAPI } from "./managementAPI.js";
import type { SignedConnection } from "./signedRequests.js";
import { OrganizationWorkspace } from "./organizationWorkspace.js";
import { UsageGroupsScreen } from "./usageGroupsScreen.js";
import { UsageScreen } from "./usageScreen.js";

export interface OrganizationConsoleProps {
  createClient: () => ManagementClient;
  route: Route;
  navigate: (route: Route) => void;
  memberName?: (userID: string) => string;
  onBlocked?: (refusal: AccessRefusal) => void;
  onChecked?: () => void;
  onReady?: () => void;
  connection?: SignedConnection;
  assistantSlot?: HTMLElement | null;
}

export function OrganizationConsole({
  createClient,
  route,
  navigate,
  memberName,
  onBlocked,
  onChecked,
  onReady,
  connection,
  assistantSlot,
}: OrganizationConsoleProps) {
  const [api, setAPI] = useState<ManagementAPI>();
  useEffect(() => {
    const client = createClient();
    const created = createManagementAPI(client, (outcome) => {
      const refusal = accessRefusal(outcome);
      if (refusal && onBlocked) {
        onBlocked(refusal);
      }
    });
    setAPI(created);
    if (onChecked) {
      void created.readOrganization().finally(onChecked);
    }
    return () => client.close();
  }, []);
  if (!api) {
    return null;
  }
  let signed = connection;
  if (connection) {
    signed = {
      ...connection,
      readOrganization: api.readOrganization,
      listAPIKeys: api.listAPIKeys,
      listApprovedMembers: api.listApprovedMembers,
      listPasskeys: api.listPasskeys,
    };
  }
  const assistants =
    route.view === "assistants" || route.view === "knowledgeBase";
  return (
    <>
      {route.view === "apiKeys" && (
        <APIKeysScreen api={api} memberName={memberName} connection={signed} />
      )}
      {route.view === "usage" && <UsageScreen api={api} />}
      {route.view === "usageGroups" && <UsageGroupsScreen api={api} />}
      {route.view === "enrollmentKey" && signed && (
        <EnrollmentKeyScreen connection={signed} />
      )}
      {route.view === "members" && <MembersScreen connection={signed} />}
      <div hidden={!assistants} className="console-view">
        <OrganizationWorkspace
          api={api}
          route={route}
          navigate={navigate}
          listSlot={assistantSlot}
          onReady={onReady}
        />
      </div>
    </>
  );
}
