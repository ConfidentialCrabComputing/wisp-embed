import { createRoot } from "react-dom/client";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import { loadCase } from "../demoConfig.js";
import { RobotPage } from "./robotPage.js";
import "../wisp.css";
import "./robot.css";

// The page's backend holds the API key and hands out Session Tokens; nothing
// else. Attestation verification is on (no `verification: "off"`).
async function start(): Promise<void> {
  const root = document.getElementById("root");
  if (!root) {
    throw new Error("The page has no #root");
  }
  const { serviceURL, assistantID, getSessionToken } = await loadCase("robot");
  const client = createAssistantClient({ serviceURL, assistantID, getSessionToken });
  createRoot(root).render(<RobotPage client={client} />);
}

void start();
