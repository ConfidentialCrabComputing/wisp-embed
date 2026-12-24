import { createRoot } from "react-dom/client";
import styles from "./staff.css?inline";
import { StaffPanel } from "./staffPanel.js";
import type { StaffPanelProps } from "./staffPanel.js";

export interface MountedPanel {
  update: (props: StaffPanelProps) => void;
  unmount: () => void;
}

/** Shows the staff panel inside an element, behind a shadow root, so that the styles of the back office and of the panel never meet. */
export function mountStaffPanel(element: HTMLElement, props: StaffPanelProps): MountedPanel {
  const shadow = element.shadowRoot ?? element.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(styles);
  shadow.adoptedStyleSheets = [sheet];
  const root = createRoot(shadow);
  root.render(<StaffPanel {...props} />);
  return { update: (next) => root.render(<StaffPanel {...next} />), unmount: () => root.unmount() };
}
