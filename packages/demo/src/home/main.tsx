import { createRoot, hydrateRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { cases } from "../cases.js";
import { loadConfig } from "../demoConfig.js";
import { Home } from "./homePage.js";
import { shots } from "./shots.js";

// Only the cases whose Assistant the backend knows are shown. The page does not wait for the backend: it shows every case, then drops the ones the backend does not know.
async function start(): Promise<void> {
  const element = document.getElementById("root");
  if (!element) {
    throw new Error("The page has no #root");
  }
  const everyCase = <Home available={cases} />;
  // A built page comes with every case already drawn in its HTML (prerender.tsx), and React takes that over. The dev server's page comes empty.
  let root: Root;
  if (element.hasChildNodes()) {
    root = hydrateRoot(element, everyCase);
  } else {
    root = createRoot(element);
    root.render(everyCase);
  }
  const config = await loadConfig();
  const known = cases.filter((item) => config.assistants[item.key]);
  if (known.length < cases.length) {
    root.render(<Home available={known} />);
  }
}

void start();

// The slides behind the other tabs are fetched once the page has loaded, so a tab shows its picture at once.
addEventListener("load", () => {
  for (const shot of Object.values(shots)) {
    if (shot) {
      new Image().src = shot.slide;
    }
  }
});
