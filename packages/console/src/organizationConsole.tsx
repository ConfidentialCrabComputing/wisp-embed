import type { ManagementClient } from "@usewisp/embed-sdk/managementClient";
import { useEffect, useState } from "react";
import { accessRefusal } from "./accessRefusal.js";
import type { AccessRefusal } from "./accessRefusal.js";
import { APIKeysScreen } from "./apiKeysScreen.js";
import { routeAssistantID } from "./consoleRoutes.js";
import type { Route } from "./consoleRoutes.js";
import { BackOffices } from "./backOffices.js";
import { ConnectScreen } from "./connectScreen.js";
import { DisconnectScreen } from "./disconnectScreen.js";
import { InstallScreen } from "./installScreen.js";
import { EnrollmentKeyScreen } from "./enrollmentKeyScreen.js";
import { MembersScreen } from "./membersScreen.js";
import { createManagementAPI } from "./managementAPI.js";
import type { ManagementAPI } from "./managementAPI.js";
import type { SignedConnection, Signing } from "./signedRequests.js";
import { OrganizationWorkspace } from "./organizationWorkspace.js";
import { UsageScreen } from "./usageScreen.js";

export interface OrganizationConsoleProps {
  createClient: () => ManagementClient;
  serviceURL: string;
  route: Route;
  navigate: (route: Route) => void;
  memberName?: (userID: string) => string;
  onBlocked?: (refusal: AccessRefusal) => void;
  onChecked?: () => void;
  onReady?: () => void;
  connection?: SignedConnection;
  owner?: Signing;
  assistantSlot?: HTMLElement | null;
}

export function OrganizationConsole({
  createClient,
  serviceURL,
  route,
  navigate,
  memberName,
  onBlocked,
  onChecked,
  onReady,
  connection,
  owner,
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
    route.view === "assistants" || routeAssistantID(route) !== undefined;
  return (
    <>
      {route.view === "apiKeys" && (
        <>
          <APIKeysScreen
            api={api}
            memberName={memberName}
            connection={signed}
          />
          <BackOffices api={api} />
        </>
      )}
      {(route.view === "install" || route.view === "houseStyle") && (
        <InstallScreen api={api} navigate={navigate} tab={route.view} />
      )}
      {route.view === "connect" && (
        <ConnectScreen api={api} connection={signed} navigate={navigate} owner={owner} />
      )}
      {route.view === "disconnect" && <DisconnectScreen api={api} />}
      {route.view === "usage" && <UsageScreen api={api} />}
      {route.view === "enrollmentKey" && signed && (
        <EnrollmentKeyScreen connection={signed} api={api} />
      )}
      {route.view === "members" && <MembersScreen connection={signed} />}
      <div hidden={!assistants} className="console-view">
        <OrganizationWorkspace
          api={api}
          serviceURL={serviceURL}
          route={route}
          navigate={navigate}
          listSlot={assistantSlot}
          onReady={onReady}
        />
      </div>
    </>
  );
}
