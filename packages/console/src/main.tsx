import { ClerkProvider } from "@clerk/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { clerkAppearance } from "./clerkAppearance.js";
import { Console } from "./console.js";
import "./styles.css";
import "./shell.css";
import "./workspace.css";
import "./screens.css";

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as
  string | undefined;
const serviceURL = import.meta.env.VITE_SERVICE_URL as string | undefined;
const root = document.getElementById("root");

if (!publishableKey || !serviceURL || !root) {
  throw new Error(
    "VITE_CLERK_PUBLISHABLE_KEY and VITE_SERVICE_URL are required",
  );
}

createRoot(root).render(
  <StrictMode>
    <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance}>
      <Console serviceURL={serviceURL} />
    </ClerkProvider>
  </StrictMode>,
);
