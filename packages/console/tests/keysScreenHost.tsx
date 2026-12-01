import { useState } from "react";
import { APIKeysScreen } from "../src/apiKeysScreen.js";
import type { CreatedAPIKey, ManagementAPI } from "../src/managementAPI.js";

export function KeysScreen({
  api,
  memberName,
}: {
  api: ManagementAPI;
  memberName?: (userID: string) => string;
}) {
  const [created, setCreated] = useState<CreatedAPIKey>();
  return (
    <APIKeysScreen
      api={api}
      created={created}
      onSecret={setCreated}
      memberName={memberName}
    />
  );
}
