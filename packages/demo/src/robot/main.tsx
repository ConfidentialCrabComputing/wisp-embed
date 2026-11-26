import { createRoot } from "react-dom/client";
import { createAssistantClient } from "@wisp-embed/sdk/client";
import { sessionTokenSchema } from "@wisp-embed/protocol/sessionToken";
import { sessionTokenRoute } from "../demoUser.js";
import { RobotPage } from "./robotPage.js";
import "./robot.css";

const serviceURL = import.meta.env.VITE_WISP_SERVICE_URL as string | undefined;
const assistantID = import.meta.env.VITE_ROBOT_ASSISTANT_ID as string | undefined;
const root = document.getElementById("root");

if (!serviceURL || !assistantID || !root) {
  throw new Error("VITE_WISP_SERVICE_URL and VITE_ROBOT_ASSISTANT_ID are required: start the page with scripts/robotDev.ts");
}

// The only thing the page's backend does: it holds the API key and hands out
// Session Tokens. Attestation verification is on (no `verification: "off"`).
const client = createAssistantClient({
  serviceURL,
  assistantID,
  getSessionToken: async () => {
    const response = await fetch(sessionTokenRoute, { method: "POST" });
    if (!response.ok) {
      throw new Error(`The page's backend answered HTTP ${response.status}`);
    }
    return sessionTokenSchema.parse(await response.json());
  },
});

createRoot(root).render(<RobotPage client={client} />);
