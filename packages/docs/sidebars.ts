import type { SidebarsConfig } from "@docusaurus/plugin-content-docs";

const sidebars: SidebarsConfig = {
  embedSidebar: [
    "index",
    "concepts",
    "quick-start",
    "agent-guide",
    { type: "category", label: "Set up", collapsed: false, items: ["organization", "console", "members", "api-keys", "key-recovery"] },
    {
      type: "category",
      label: "Build",
      collapsed: false,
      items: ["assistants", "session-tokens", "static-sites", "react", "transcript", "client-tools", "knowledge-base", "page-context", "images", "documents", "dictation", "conversations", "statuses-and-errors", "usage-and-limits", "javascript-sdk"],
    },
    { type: "category", label: "Go live", collapsed: false, items: ["go-live", "integration-requirements"] },
    { type: "category", label: "Security", collapsed: false, items: ["security", "guarantee"] },
    { type: "category", label: "Reference", collapsed: false, items: ["assistant-document", "api", "cli", "limits"] },
  ],
};

export default sidebars;
