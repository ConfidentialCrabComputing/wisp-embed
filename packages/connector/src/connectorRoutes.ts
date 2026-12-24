/*
 * The routes of a connector, under one base path of the back office. The
 * staff routes need the staff member's own session of that back office and
 * refuse another site; the public ones serve any visitor of the site.
 */
export const staffRoutes = {
  session: "session",
  attention: "attention",
  tools: "tools",
  proposals: "proposals",
  log: "log",
} as const;

export const publicRoutes = { tools: "public/tools", cards: "public/cards", requests: "public/requests", alive: "public/alive" } as const;

export const staffHeader = "x-wisp-staff";
