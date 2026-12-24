const mostCharacters = 90;

/*
 * Whether what the Assistant wrote before it used a tool only announces the
 * tool, such as "Let me check." One short sentence gives its place to the
 * answer; anything longer says something of its own, and stays.
 */
export function isAnnouncement(text: string): boolean {
  const said = text.trim();
  return said.length <= mostCharacters && !/[.!?…]\s+\S/.test(said);
}
