import { ClerkProvider } from "@clerk/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { clerkAppearance } from "./clerkAppearance.js";
import { Console } from "./console.js";
import "@fontsource/noto-sans/300.css";
import "@fontsource/noto-sans/400.css";
import "@fontsource/noto-sans/500.css";
import "@fontsource/noto-sans/600.css";
import "@fontsource/roboto-mono/400.css";
import "./shell.css";
import "./splash.css";
import "./popovers.css";
import "./assistants.css";
import "./publicAssistant.css";
import "./install.css";
import "./appearance.css";
import "./screens.css";
import "./keysTable.css";
import "./members.css";
import "./knowledge.css";
import "./settingRows.css";
import "./setupState.css";
import "./requestSentSheet.css";
import "./linkSteps.css";
import "./modal.css";
import "./select.css";
import "./consoleBar.css";
import "./membersTable.css";
import "./keyChecklist.css";
import "./hoverStates.css";
import "./operator.css";
import "./responsive.css";
import "./copilot.css";
import "./sidebarNarrow.css";
import { copilotSettings } from "./copilot.js";

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as
  | string
  | undefined;
const serviceURL = import.meta.env.VITE_SERVICE_URL as string | undefined;
const copilot = copilotSettings(
  import.meta.env.VITE_COPILOT_ASSISTANT_ID as string | undefined,
);
const operatorOrganizationID = import.meta.env
  .VITE_OPERATOR_CLERK_ORGANIZATION_ID as string | undefined;
const root = document.getElementById("root");

if (!publishableKey || !serviceURL || !root) {
  throw new Error(
    "VITE_CLERK_PUBLISHABLE_KEY and VITE_SERVICE_URL are required",
  );
}

createRoot(root).render(
  <StrictMode>
    <ClerkProvider
      publishableKey={publishableKey}
      appearance={clerkAppearance}
      signInUrl="/"
      signUpUrl="/"
    >
      <Console
        serviceURL={serviceURL}
        operatorOrganizationID={operatorOrganizationID}
        copilot={copilot}
      />
    </ClerkProvider>
  </StrictMode>,
);
