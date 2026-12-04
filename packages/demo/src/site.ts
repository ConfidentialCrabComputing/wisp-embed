/*
 * Where the site's two halves live. In production the main site serves the
 * main page at usewisp.io/embed and the cases stay on the demo's own domain
 * (scripts/buildSite.ts names both). Anywhere else they are one site.
 */
export const homeURL = String(import.meta.env.VITE_HOME_URL ?? "/");
export const casesOrigin = String(import.meta.env.VITE_CASES_ORIGIN ?? "");
