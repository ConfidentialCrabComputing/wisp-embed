import type { ManagementClient } from "@usewisp/embed-sdk/managementClient";
import { useEffect, useState } from "react";
import type { Route } from "./consoleRoutes.js";
import { createOperatorAPI } from "./operatorAPI.js";
import type { OperatorAPI } from "./operatorAPI.js";
import { OperatorOrganizationsScreen } from "./operatorOrganizationsScreen.js";
import { OperatorUsageScreen } from "./operatorUsageScreen.js";

export interface OperatorConsoleProps {
  createClient: () => ManagementClient;
  route: Route;
}

export function OperatorConsole({ createClient, route }: OperatorConsoleProps) {
  const [api, setAPI] = useState<OperatorAPI>();
  useEffect(() => {
    const client = createClient();
    setAPI(createOperatorAPI(client));
    return () => client.close();
  }, []);
  if (!api) {
    return null;
  }
  if (route.view === "operatorUsage") {
    return <OperatorUsageScreen api={api} />;
  }
  if (route.view === "organizations") {
    return <OperatorOrganizationsScreen api={api} />;
  }
  return null;
}
