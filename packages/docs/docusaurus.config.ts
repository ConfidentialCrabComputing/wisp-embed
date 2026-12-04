import { themes as prismThemes } from "prism-react-renderer";
import type { Config, Plugin } from "@docusaurus/types";
import type * as Preset from "@docusaurus/preset-classic";

const contentPath = "../../docs/organizations";

/* The order of llms.txt and llms-full.txt: the overview, the agent guide, then the sidebar's order. tests/site.test.mjs holds the same list. */
const readingOrder = [
  "index",
  "agent-guide",
  "concepts",
  "quick-start",
  "organization",
  "console",
  "members",
  "api-keys",
  "key-recovery",
  "assistants",
  "session-tokens",
  "react",
  "client-tools",
  "knowledge-base",
  "page-context",
  "images",
  "dictation",
  "conversations",
  "statuses-and-errors",
  "usage-and-limits",
  "javascript-sdk",
  "go-live",
  "integration-requirements",
  "security",
  "guarantee",
  "assistant-document",
  "api",
  "cli",
  "limits",
];

/*
 * Docusaurus wraps its own CSS in cascade layers so that unlayered site CSS
 * wins. postcss-preset-env rewrites those layers into raised specificity for
 * browsers without @layer support, and then the theme loses to Docusaurus'
 * defaults. Every browser this site targets has @layer, so keep it native.
 */
function nativeCascadeLayers(): Plugin {
  return {
    name: "native-cascade-layers",
    configurePostCss(options) {
      for (const plugin of options.plugins) {
        if (Array.isArray(plugin) && String(plugin[0]).includes("postcss-preset-env")) {
          plugin[1] = { ...plugin[1], features: { "cascade-layers": false } };
        }
      }
      return options;
    },
  };
}

const config: Config = {
  title: "Wisp Embed",
  tagline: "A confidential AI assistant inside your product",
  favicon: "img/favicon.png",
  future: { v4: true },
  url: "https://docs.embed.usewisp.io",
  baseUrl: "/",
  organizationName: "ConfidentialCrabComputing",
  projectName: "wisp-embed",
  onBrokenLinks: "throw",
  markdown: { format: "detect", hooks: { onBrokenMarkdownLinks: "throw" } },
  i18n: { defaultLocale: "en", locales: ["en"] },
  presets: [
    [
      "classic",
      {
        docs: { path: contentPath, routeBasePath: "/", sidebarPath: "./sidebars.ts" },
        blog: false,
        theme: { customCss: "./src/css/custom.css" },
      } satisfies Preset.Options,
    ],
  ],
  themes: [["@easyops-cn/docusaurus-search-local", { hashed: true, docsDir: contentPath, docsRouteBasePath: "/", indexBlog: false }]],
  plugins: [
    nativeCascadeLayers,
    [
      "docusaurus-plugin-llms",
      {
        docsDir: [{ path: contentPath, routeBasePath: "/" }],
        generateMarkdownFiles: true,
        includeOrder: readingOrder.map((page) => `${page}.md`),
        rootContent: "An AI coding agent integrating Wisp Embed should read agent-guide.md first: it is self-contained.",
      },
    ],
  ],
  themeConfig: {
    colorMode: { respectPrefersColorScheme: true },
    navbar: {
      title: "Embed",
      logo: { alt: "Wisp", src: "img/wisp-wordmark-ink.svg", srcDark: "img/wisp-wordmark-cream.svg" },
      items: [
        { type: "docSidebar", sidebarId: "embedSidebar", label: "Docs", position: "left" },
        { href: "pathname:///llms.txt", label: "llms.txt", position: "right", className: "navbar__link--wisp-cta" },
        { href: "https://docs.usewisp.io", label: "Wisp docs", position: "right" },
      ],
    },
    footer: { style: "light", copyright: `Copyright © ${new Date().getFullYear()} Wisp` },
    prism: { theme: prismThemes.github, darkTheme: prismThemes.vsDark },
  } satisfies Preset.ThemeConfig,
};

export default config;
