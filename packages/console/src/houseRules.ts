const heading = "## House rules";
const introduction = "The people who look after this site wrote these rules. Follow them, unless something above forbids it.";
const section = /\n*## House rules\n[\s\S]*?(?=\n## |$)/;

export function withoutHouseRules(template: string): string {
  return template.replace(section, "");
}

/** The instructions with these rules as one section of their own, in place of the former one. What comes after the section stays. */
export function withHouseRules(template: string, rules: string): string {
  const written = rules.replaceAll(/^## /gm, "### ").trim();
  if (written === "") {
    return withoutHouseRules(template);
  }
  const text = `\n\n${heading}\n${introduction}\n\n${written}`;
  if (section.test(template)) {
    return template.replace(section, () => text);
  }
  return `${template.trimEnd()}${text}`;
}
