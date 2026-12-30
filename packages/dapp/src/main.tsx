import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { loadConfig } from "./config.js";
import { errorMessage } from "./errorMessage.js";
import { browserProvider } from "./wallets.js";
import "./styles.css";

const root = createRoot(document.getElementById("root") as HTMLElement);

loadConfig(location.href)
  .then((config) => root.render(<App config={config} provider={browserProvider()} />))
  .catch((error: unknown) => root.render(<p className="notice">This page could not start: {errorMessage(error)}</p>));
