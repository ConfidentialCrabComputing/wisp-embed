import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { RichText } from "../src/panel/richText.js";

const html = (text: string) => renderToStaticMarkup(<RichText text={text} />);

it("never turns a reply into HTML, an image or an unsafe link", () => {
  const shown = html("<img src=x onerror=alert(1)> [a](javascript:alert(1)) ![b](https://evil.example/x.png)");
  expect(shown).not.toMatch(/<img|href="javascript/);
  expect(html("[site](https://shop.example/a)")).toContain('<a href="https://shop.example/a" target="_blank" rel="noopener noreferrer">site</a>');
});

it("shows only the answer when the model wrote its thinking before it", () => {
  expect(html("It is in stock.\n</think>\n\nIt is in stock.")).toBe("<p>It is in stock.</p>");
});

it("shows lists, bold text and tables", () => {
  expect(html("- one\n- **two**")).toBe("<ul><li>one</li><li><strong>two</strong></li></ul>");
  expect(html("| A | B |\n|---|---|\n| 1 | 2 |")).toContain("<td>2</td>");
});

it("opens a path of the site on the site, and never on another one", () => {
  const onSite = (text: string) => renderToStaticMarkup(<RichText text={text} site="https://shop.example" />);
  expect(onSite("[the article](/help/latency)")).toContain('href="https://shop.example/help/latency"');
  expect(onSite("Full article: /help/latency.")).toContain('href="https://shop.example/help/latency"');
  expect(onSite("yes and/or no, 1/2")).not.toContain("href");
  expect(html("[the article](/help/latency)")).toBe("<p>the article</p>");
});

it("shows italic text and quotes, and leaves stars and underscores that are not marks", () => {
  expect(html("*severe* allergy, _all nuts_, ***now***")).toBe("<p><em>severe</em> allergy, <em>all nuts</em>, <strong><em>now</em></strong></p>");
  expect(html("**Very *very* good**")).toBe("<p><strong>Very <em>very</em> good</strong></p>");
  expect(html("> The Norr is back.\n> *Soon*\n\nShall I send it?")).toBe("<blockquote><p>The Norr is back.</p><p><em>Soon</em></p></blockquote><p>Shall I send it?</p>");
  for (const text of ["2 * 3 * 4 and 35*50*85", "file_name_final and __x", "a * b"]) {
    expect(html(text)).toBe(`<p>${text}</p>`);
  }
  expect(html(`${">".repeat(5000)} <b>deep</b>`)).toBe("<blockquote><p>&lt;b&gt;deep&lt;/b&gt;</p></blockquote>");
});

it("makes a phone number a link that calls it, in bold text too, and nothing else", () => {
  const phone = (text: string, address: string) => `<a href="tel:${address}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  expect(html("Call **+33 2 61 91 04 20** now")).toContain(phone("+33 2 61 91 04 20", "+33261910420"));
  expect(html("Appelez le **0261910420**")).toContain(phone("0261910420", "0261910420"));
  expect(html("Order 0261910420, €1 290 000, 27/12/2026")).not.toContain("href");
});
