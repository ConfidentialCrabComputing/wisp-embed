import { describe, expect, it } from "vitest";
import { reduceToSections } from "../src/knowledgeText.js";
import type { KnowledgeMediaType, Section } from "../src/knowledgeText.js";

async function sectionsOf(mediaType: KnowledgeMediaType, content: string): Promise<Section[]> {
  const sections: Section[] = [];
  for await (const section of reduceToSections(mediaType, content)) {
    sections.push(section);
  }
  return sections;
}

describe("reducing Markdown", () => {
  it("opens a section at every ATX and Setext heading, keeps the heading path and the text before the first heading", async () => {
    const markdown = ["Before any heading.", "", "Billing", "=======", "", "Pay monthly.", "", "## Refunds", "", "Within 30 days.", "", "Plans", "-----", "", "Two plans.", "", "# Support", "", "Write to us."].join("\n");
    expect(await sectionsOf("text/markdown", markdown)).toEqual([
      { headingPath: [], paragraphs: ["Before any heading."] },
      { headingPath: ["Billing"], paragraphs: ["Pay monthly."] },
      { headingPath: ["Billing", "Refunds"], paragraphs: ["Within 30 days."] },
      { headingPath: ["Billing", "Plans"], paragraphs: ["Two plans."] },
      { headingPath: ["Support"], paragraphs: ["Write to us."] },
    ]);
  });

  it("keeps a skipped heading level under its nearest ancestor and drops sections without text", async () => {
    const markdown = "# Guide\n\n### Deep\n\nDeep text.\n\n## Empty\n\n## Filled\n\nFilled text.\n";
    expect(await sectionsOf("text/markdown", markdown)).toEqual([
      { headingPath: ["Guide", "Deep"], paragraphs: ["Deep text."] },
      { headingPath: ["Guide", "Filled"], paragraphs: ["Filled text."] },
    ]);
  });

  it("keeps a line break written as inline HTML apart, and joins inline tags without a space", async () => {
    expect(await sectionsOf("text/markdown", "alpha<br>beta and un<b>bold</b>ed<p>para</p>")).toEqual([{ headingPath: [], paragraphs: ["alpha beta and unbolded para"] }]);
  });

  it("never reads a heading inside fenced code, and keeps lists, quotes and inline formatting as plain text", async () => {
    const markdown = ["# Setup", "", "```sh", "# not a heading", "npm install", "```", "", "- first *item*", "- second `item`", "", "> quoted **text**", "", "A [link](https://example.com) and <b>bold</b> ![logo](x.png)."].join("\n");
    expect(await sectionsOf("text/markdown", markdown)).toEqual([
      { headingPath: ["Setup"], paragraphs: ["# not a heading npm install", "first item", "second item", "quoted text", "A link and bold logo."] },
    ]);
  });
});

describe("reducing a long Markdown file", () => {
  it("parses it in chunks without cutting a fence across a chunk boundary, carrying the heading path, while the event loop runs", async () => {
    const filler: string[] = [];
    while (filler.join("\n\n").length < 65_500) {
      filler.push(`Paragraph ${filler.length} ${"x".repeat(30)}.`);
    }
    const fence = ["```", "# not a heading", "y".repeat(100), "", "code after a blank line", "```"].join("\n");
    const tail = Array.from({ length: 3_000 }, (_, index) => `Tail ${index} ${"w".repeat(40)}`).join("\n\n");
    const markdown = [`# Top`, filler.join("\n\n").slice(0, 65_500), fence, "## Child", "Child text.", tail].join("\n\n");
    let ticks = 0;
    const interval = setInterval(() => (ticks += 1), 0);
    const sections = await sectionsOf("text/markdown", markdown);
    clearInterval(interval);
    expect([...new Set(sections.map((section) => section.headingPath.join(" > ")))]).toEqual(["Top", "Top > Child"]);
    expect(sections.flatMap((section) => section.paragraphs).filter((paragraph) => paragraph.startsWith("Tail "))).toHaveLength(3_000);
    expect(sections[0]?.paragraphs).toContain(`# not a heading ${"y".repeat(100)} code after a blank line`);
    expect(ticks).toBeGreaterThan(0);
  });

  it("closes a fence inside a quote, so a later fence across the chunk boundary stays whole", async () => {
    const filler: string[] = [];
    while (filler.join("\n\n").length < 65_300) {
      filler.push(`Paragraph ${filler.length} ${"x".repeat(30)}.`);
    }
    const quoted = ["> ```", "> quoted code", "> ```"].join("\n");
    const fence = ["```", "# not a heading", "y".repeat(250), "", "more code", "```"].join("\n");
    const markdown = ["# Top", filler.join("\n\n").slice(0, 65_300), quoted, fence, "## Child", "Child text."].join("\n\n");
    const sections = await sectionsOf("text/markdown", markdown);
    expect(sections.map((section) => section.headingPath)).toEqual([["Top"], ["Top", "Child"]]);
  });

  it("ends a quoted fence with its quote, so a later fence across the chunk boundary stays whole, and gives a long text in parts", async () => {
    const filler: string[] = [];
    while (filler.join("\n\n").length < 65_300) {
      filler.push(`Paragraph ${filler.length} ${"x".repeat(30)}.`);
    }
    const unclosed = ["> ```", "> quoted code"].join("\n");
    const fence = ["```", "# not a heading", "y".repeat(250), "", "more code", "```"].join("\n");
    const markdown = ["# Top", filler.join("\n\n").slice(0, 65_300), unclosed, "After the quote.", fence, "## Child", "Child text."].join("\n\n");
    const sections = await sectionsOf("text/markdown", markdown);
    expect(sections.map((section) => section.headingPath)).toEqual([["Top"], ["Top", "Child"]]);
    const plain = await sectionsOf("text/plain", Array.from({ length: 5_000 }, (_, index) => `Line ${index} ${"z".repeat(40)}`).join("\n\n"));
    expect(plain.length).toBeGreaterThan(1);
    expect(plain.every((section) => section.headingPath.length === 0)).toBe(true);
    expect(plain.flatMap((section) => section.paragraphs)).toHaveLength(5_000);
  });

  it("keeps chunking past an indented pseudo-fence, never closes a top-level fence from a quote, and cuts a fence left open past the chunk cap", async () => {
    const paragraphs = (count: number, word: string) => Array.from({ length: count }, (_, index) => `${word} ${index} ${"v".repeat(40)}`).join("\n\n");
    const pseudo = await sectionsOf("text/markdown", ["    ```", "", paragraphs(5_000, "After")].join("\n"));
    expect(pseudo.length).toBeGreaterThan(1);
    const filler: string[] = [];
    while (filler.join("\n\n").length < 65_300) {
      filler.push(`Paragraph ${filler.length} ${"x".repeat(30)}.`);
    }
    const fence = ["```", "> ```", "# not a heading", "y".repeat(250), "", "more code", "```"].join("\n");
    const quotedMarker = await sectionsOf("text/markdown", ["# Top", filler.join("\n\n").slice(0, 65_300), fence, "## Child", "Child text."].join("\n\n"));
    expect([...new Set(quotedMarker.map((section) => section.headingPath.join(" > ")))]).toEqual(["Top", "Top > Child"]);
    const unclosed = await sectionsOf("text/markdown", ["```", paragraphs(20_000, "Open")].join("\n"));
    expect(unclosed.length).toBeGreaterThan(1);
  });

  it("opens no fence from a tab-indented marker or a backtick fence whose info string holds a backtick, and closes none from a four-space-indented marker", async () => {
    const filler: string[] = [];
    while (filler.join("\n\n").length < 65_300) {
      filler.push(`Paragraph ${filler.length} ${"x".repeat(30)}.`);
    }
    const realFence = ["```", "    ```", "# not a heading", "y".repeat(250), "", "more code", "```"].join("\n");
    for (const opener of ["\t```", "``` a`b"]) {
      const pseudo = await sectionsOf("text/markdown", [opener, "", Array.from({ length: 5_000 }, (_, index) => `After ${index} ${"v".repeat(40)}`).join("\n\n")].join("\n"));
      expect(pseudo.length, opener).toBeGreaterThan(1);
    }
    const sections = await sectionsOf("text/markdown", ["# Top", filler.join("\n\n").slice(0, 65_300), realFence, "## Child", "Child text."].join("\n\n"));
    expect([...new Set(sections.map((section) => section.headingPath.join(" > ")))]).toEqual(["Top", "Top > Child"]);
  });

  it("slices a single Markdown line longer than the parser cap, keeping every word", async () => {
    const line = Array.from({ length: 250_000 }, (_, index) => `w${index % 10}`).join(" ");
    const sections = await sectionsOf("text/markdown", line);
    const paragraphs = sections.flatMap((section) => section.paragraphs);
    expect(paragraphs.length).toBeGreaterThan(1);
    expect(paragraphs.join(" ")).toBe(line);
  });

  it("keeps code as code when a fence runs past the chunk cap, and every line longer than the cap verbatim", async () => {
    const code = Array.from({ length: 12_000 }, (_, index) => `# code ${index} ${"c".repeat(40)}`).join("\n");
    const long = `${"q".repeat(400_000)} <script>${"q".repeat(300_000)}`;
    const markdown = ["# Top", "```", code, long, "```", "## After", "Text."].join("\n");
    const sections = await sectionsOf("text/markdown", markdown);
    expect([...new Set(sections.map((section) => section.headingPath.join(" > ")))]).toEqual(["Top", "Top > After"]);
    const qs = (found: Section[]) => found.flatMap((section) => section.paragraphs).join("").split("q").length - 1;
    expect(qs(sections)).toBe(700_000);
    expect(qs(await sectionsOf("text/markdown", ["# Top", long].join("\n")))).toBe(700_000);
  });

  it("keeps a Setext title with its underline when a chunk is cut at a line end", async () => {
    const lines: string[] = [];
    let size = 0;
    while (size < 131_000) {
      const line = `###### f${lines.length} ${"x".repeat(40)}`;
      lines.push(line);
      size += line.length + 1;
    }
    lines.push(`###### pad ${"p".repeat(131_069 - size - 12)}`);
    const sections = await sectionsOf("text/markdown", [...lines, "Title", "=====", "After the title."].join("\n"));
    expect(sections.find((section) => section.headingPath.join(" > ") === "Title")?.paragraphs).toEqual(["After the title."]);
  });

  it("drops script, style and comment blocks holding blank lines across a chunk boundary", async () => {
    const filler = `# Real\n\n${"word ".repeat(13_200)}`;
    for (const block of ["<script>\nvar a = 1;\n\nvar SECRET = 2;\n</script>", "<style>\np { x: 1 }\n\n.SECRET { y: 2 }\n</style>", "<!--\ndraft\n\n# Fake heading\n\nSECRET draft\n-->"]) {
      const sections = await sectionsOf("text/markdown", `${filler}\n${block}\n\nEnd.`);
      const text = sections.flatMap((section) => section.paragraphs).join("\n");
      expect(text, block).not.toContain("SECRET");
      expect(text, block).toContain("End.");
      expect(sections.every((section) => section.headingPath.join() === "Real"), block).toBe(true);
    }
  });

  it("closes a list item's fence only at its own indentation, reads CRLF like LF, and keeps a tilde run in a long line", async () => {
    const filler: string[] = [];
    while (filler.join("\n\n").length < 65_300) {
      filler.push(`Paragraph ${filler.length} ${"x".repeat(30)}.`);
    }
    const listFence = ["- ```", "  - ```", `  ${"y".repeat(300)}`, "", "  # still code", "  ```"].join("\n");
    const listed = await sectionsOf("text/markdown", ["# Top", filler.join("\n\n").slice(0, 65_300), listFence, "## Child", "Child text."].join("\n\n"));
    expect([...new Set(listed.map((section) => section.headingPath.join(" > ")))]).toEqual(["Top", "Top > Child"]);
    const fence = ["```", "y".repeat(600), "", "# not a heading", "```"].join("\n");
    const crlf = ["# Top", "word ".repeat(13_000), fence, "Title\n=====", "Text."].join("\n\n").replace(/\n/g, "\r\n");
    expect([...new Set((await sectionsOf("text/markdown", crlf)).map((section) => section.headingPath.join(" > ")))]).toEqual(["Top", "Title"]);
    const tildes = await sectionsOf("text/markdown", `${"x".repeat(524_287)} ~~~~`);
    expect(tildes.flatMap((section) => section.paragraphs).join("")).toContain("~~~~");
  });

  it("keeps a quoted fence past the chunk cap with its quote, a long HTML table out of the headings, and an oversized heading a heading", async () => {
    const code = Array.from({ length: 10_500 }, (_, index) => `> # code ${index} ${"c".repeat(40)}`).join("\n");
    const quoted = await sectionsOf("text/markdown", ["# Top", "", "> ```", code, "> ```", "", "## After", "", "Text."].join("\n"));
    expect([...new Set(quoted.map((section) => section.headingPath.join(" > ")))]).toEqual(["Top", "Top > After"]);
    const rows = Array.from({ length: 4_000 }, (_, index) => `# row ${index} ${"r".repeat(40)}`).join("\n");
    const table = await sectionsOf("text/markdown", ["# Top", "", "<table>", rows, "</table>", "", "## After", "", "Text."].join("\n"));
    expect([...new Set(table.map((section) => section.headingPath.join(" > ")))]).toEqual(["Top", "Top > After"]);
    const heading = await sectionsOf("text/markdown", `# ${"h".repeat(600_000)}\n\nBody.`);
    expect(heading.map((section) => [section.headingPath[0]?.slice(0, 3), section.paragraphs])).toEqual([["hhh", ["Body."]]]);
  });

  it("keeps a long list item's nested heading in the item, and reads 5,000 nested quotes", async () => {
    const items = Array.from({ length: 1_500 }, (_, index) => `  Item paragraph ${index} ${"i".repeat(30)}.`).join("\n\n");
    const listed = await sectionsOf("text/markdown", ["# Top", "- First item", items, "  # nested heading", "  After it."].join("\n\n"));
    expect([...new Set(listed.map((section) => section.headingPath.join(" > ")))]).toEqual(["Top"]);
    expect(listed.flatMap((section) => section.paragraphs)).toContain("nested heading");
    const deep = await sectionsOf("text/markdown", `# Deep\n\n${"> ".repeat(5_000)}deep text`);
    expect(deep).toEqual([{ headingPath: ["Deep"], paragraphs: ["deep text"] }]);
  });

  it("reads a line of many spaced list markers in linear time", async () => {
    const started = performance.now();
    await sectionsOf("text/markdown", `${"-  ".repeat(60)}x\n\n${"1.   ".repeat(60)}y`);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("chunks plain text at blank lines holding spaces or carriage returns", async () => {
    for (const separator of ["\n \n", "\r\n\r\n"]) {
      const text = Array.from({ length: 5_000 }, (_, index) => `Line ${index} ${"z".repeat(40)}`).join(separator);
      const sections = await sectionsOf("text/plain", text);
      expect(sections.length, JSON.stringify(separator)).toBeGreaterThan(1);
      expect(sections.flatMap((section) => section.paragraphs), JSON.stringify(separator)).toHaveLength(5_000);
    }
  });

  it("does not cut a fence opened inside a list item across a chunk boundary", async () => {
    const filler: string[] = [];
    while (filler.join("\n\n").length < 65_500) {
      filler.push(`Paragraph ${filler.length} ${"x".repeat(30)}.`);
    }
    const fence = ["- ```", "  # not a heading", `  ${"y".repeat(100)}`, "", "  code after a blank line", "  ```"].join("\n");
    const markdown = ["# Top", filler.join("\n\n").slice(0, 65_500), fence, "## Child", "Child text."].join("\n\n");
    const sections = await sectionsOf("text/markdown", markdown);
    expect(sections.map((section) => section.headingPath)).toEqual([["Top"], ["Top", "Child"]]);
  });
});

describe("reducing HTML", () => {
  it("keeps the text of content elements only, with entities decoded and no markup, script, style or comment", async () => {
    const html = `<!doctype html><html><head><title>Title</title><style>p{color:red}</style><script>var secret = 1;</script></head>
      <body class="page"><!-- hidden note --><h1 id="top">Billing &amp; plans</h1>
      <p data-x="y">Pay &euro;10 <em>per</em> month&nbsp;now.</p><noscript>Enable scripts</noscript>
      <svg><text>vector</text></svg><template><p>later</p></template><iframe>frame</iframe></body></html>`;
    expect(await sectionsOf("text/html", html)).toEqual([{ headingPath: ["Billing & plans"], paragraphs: ["Pay €10 per month now."] }]);
  });

  it("opens sections at h1 to h6, breaks paragraphs at blocks and line breaks, and separates table cells", async () => {
    const html = "<div>Intro</div><h2>Plans</h2><p>Line one<br>Line two</p><ul><li>Basic</li><li>Pro</li></ul><h3>Prices</h3><table><tr><td>Basic</td><td>5</td></tr><tr><td>Pro</td><td>9</td></tr></table><h2>Help</h2><blockquote>Ask us</blockquote>";
    expect(await sectionsOf("text/html", html)).toEqual([
      { headingPath: [], paragraphs: ["Intro"] },
      { headingPath: ["Plans"], paragraphs: ["Line one", "Line two", "Basic", "Pro"] },
      { headingPath: ["Plans", "Prices"], paragraphs: ["Basic 5", "Pro 9"] },
      { headingPath: ["Help"], paragraphs: ["Ask us"] },
    ]);
  });

  it("keeps a heading whole when it wraps a line break or a block", async () => {
    const html = "<h1>Billing<br>and plans</h1><p>Body</p><h2><div>Wrapped</div></h2><p>More</p>";
    expect(await sectionsOf("text/html", html)).toEqual([
      { headingPath: ["Billing and plans"], paragraphs: ["Body"] },
      { headingPath: ["Billing and plans", "Wrapped"], paragraphs: ["More"] },
    ]);
  });

  it("survives malformed and nested markup, and ignores headings inside discarded elements", async () => {
    const html = "<p>Open paragraph<div>Nested <script><h1>not a heading</h1></script>block</div><p>Unclosed <b>bold";
    expect(await sectionsOf("text/html", html)).toEqual([{ headingPath: [], paragraphs: ["Open paragraph", "Nested block", "Unclosed bold"] }]);
  });
});

describe("reducing plain text", () => {
  it("splits paragraphs at blank lines and collapses whitespace", async () => {
    expect(await sectionsOf("text/plain", "First line\nsame paragraph\n\n \t\nSecond   paragraph\r\n")).toEqual([{ headingPath: [], paragraphs: ["First line same paragraph", "Second paragraph"] }]);
  });

  it("gives no section for text that is empty or only whitespace", async () => {
    for (const mediaType of ["text/plain", "text/markdown", "text/html"] as const) {
      expect(await sectionsOf(mediaType, " \n\t\n "), mediaType).toEqual([]);
    }
    expect(await sectionsOf("text/html", "<p> </p><script>x</script><!-- y -->")).toEqual([]);
  });
});
