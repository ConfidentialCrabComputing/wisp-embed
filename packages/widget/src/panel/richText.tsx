import type { ReactNode } from "react";
import { phoneNumbersIn } from "./phoneNumbers.js";

interface Block {
  kind: "paragraph" | "heading" | "bullets" | "numbers" | "table" | "code" | "quote";
  lines: string[];
}

/** What a reply needs to make links: the site its paths belong to, and the phone numbers found in the whole reply. */
interface Links {
  site?: string;
  phones: ReadonlyMap<string, string>;
}

const inlinePattern = /(\*\*\*[^*\n]+\*\*\*|\*\*(?=\S)(?:[^*\n]|\*(?!\*))+\*\*|(?<![\w*])\*(?![\s*])[^*\n]*[^*\s]\*(?![\w*])|(?<![\w_])_(?![\s_])[^_\n]*[^_\s]_(?![\w_])|`[^`\n]+`|\[[^\]\n]+\]\([^\s)]+\)|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]|(?<![^\s(])\/[a-z][\w-]*(?:\/[\w-]+)+)/g;
const linkPattern = /^\[([^\]]+)\]\(([^\s)]+)\)$/;
const patterns: [Block["kind"], RegExp][] = [
  ["heading", /^#{1,6}\s+(.*)$/],
  ["bullets", /^[-*•]\s+(.*)$/],
  ["numbers", /^\d+[.)]\s+(.*)$/],
  ["table", /^(\|.*\|)$/],
  ["quote", /^(?:>\s?)+(.*)$/],
];

function safeAddress(value: string, site: string | undefined): string | undefined {
  if (!URL.canParse(value, site)) {
    return undefined;
  }
  const url = new URL(value, site);
  if (["https:", "http:", "mailto:", "tel:"].includes(url.protocol)) {
    return url.href;
  }
  return undefined;
}

function link(text: string, address: string, key: number, site: string | undefined): ReactNode {
  const href = safeAddress(address, site);
  if (!href) {
    return text;
  }
  return (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {text}
    </a>
  );
}

function withPhones(text: string, phones: Links["phones"], key: number): ReactNode {
  const written = [...phones.keys()].map((phone) => phone.replaceAll(/[+.()]/g, "\\$&"));
  if (written.length === 0) {
    return text;
  }
  const parts = text.split(new RegExp(`(${written.join("|")})`));
  if (parts.length === 1) {
    return text;
  }
  return (
    <span key={key}>
      {parts.map((part, index) => {
        const href = phones.get(part);
        return (href && link(part, href, index, undefined)) || part;
      })}
    </span>
  );
}

function isWrapped(part: string, mark: string): boolean {
  return part.length > 2 * mark.length && part.startsWith(mark) && part.endsWith(mark);
}

function inline(text: string, links: Links): ReactNode[] {
  const { site, phones } = links;
  return text.split(inlinePattern).map((part, index) => {
    if (isWrapped(part, "***")) {
      return (
        <strong key={index}>
          <em>{inline(part.slice(3, -3), links)}</em>
        </strong>
      );
    }
    if (isWrapped(part, "**")) {
      return <strong key={index}>{inline(part.slice(2, -2), links)}</strong>;
    }
    if (index % 2 === 1 && (isWrapped(part, "*") || isWrapped(part, "_"))) {
      return <em key={index}>{inline(part.slice(1, -1), links)}</em>;
    }
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
      return <code key={index}>{part.slice(1, -1)}</code>;
    }
    const linked = linkPattern.exec(part);
    if (linked) {
      return link(linked[1] ?? "", linked[2] ?? "", index, site);
    }
    if (/^(?:https?:\/)?\//.test(part)) {
      return link(part, part, index, site);
    }
    return withPhones(part, phones, index);
  });
}

function blockOf(line: string): Block {
  for (const [kind, pattern] of patterns) {
    const matched = pattern.exec(line);
    if (matched) {
      return { kind, lines: [matched[1] ?? ""] };
    }
  }
  return { kind: "paragraph", lines: [line] };
}

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let code: Block | undefined;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      if (code) {
        code = undefined;
        continue;
      }
      code = { kind: "code", lines: [] };
      blocks.push(code);
      continue;
    }
    if (code) {
      code.lines.push(raw);
      continue;
    }
    if (line === "") {
      continue;
    }
    const block = blockOf(line);
    const last = blocks.at(-1);
    if (last?.kind === block.kind && ["bullets", "numbers", "table", "quote"].includes(block.kind)) {
      last.lines.push(...block.lines);
      continue;
    }
    blocks.push(block);
  }
  return blocks;
}

function cells(row: string): string[] {
  return row.slice(1, -1).split("|").map((cell) => cell.trim());
}

function Table({ rows, links }: { rows: string[]; links: Links }) {
  const [head = "", ...body] = rows.filter((row) => !/^[|\s:-]+$/.test(row));
  return (
    <div className="table">
      <table>
        <thead>
          <tr>
            {cells(head).map((cell, index) => (
              <th key={index}>{inline(cell, links)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, index) => (
            <tr key={index}>
              {cells(row).map((cell, position) => (
                <td key={position}>{inline(cell, links)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function BlockView({ block, links }: { block: Block; links: Links }) {
  const items = () => block.lines.map((line, index) => <li key={index}>{inline(line, links)}</li>);
  if (block.kind === "bullets") {
    return <ul>{items()}</ul>;
  }
  if (block.kind === "numbers") {
    return <ol>{items()}</ol>;
  }
  if (block.kind === "table") {
    return <Table rows={block.lines} links={links} />;
  }
  if (block.kind === "quote") {
    return (
      <blockquote>
        {blocksOf(block.lines.join("\n")).map((quoted, index) => (
          <BlockView key={index} block={quoted} links={links} />
        ))}
      </blockquote>
    );
  }
  if (block.kind === "code") {
    return <pre>{block.lines.join("\n")}</pre>;
  }
  if (block.kind === "heading") {
    return (
      <p>
        <strong>{inline(block.lines[0] ?? "", links)}</strong>
      </p>
    );
  }
  return <p>{inline(block.lines[0] ?? "", links)}</p>;
}

const thinkingEnd = "</think>";

/** The answer of a reply, without the thinking that a model can write before it. */
export function answerOf(reply: string): string {
  return reply.split(thinkingEnd).at(-1) ?? "";
}

/*
 * Shows a reply with a small Markdown subset. Every node is built by React
 * from text, so no HTML, image or script of a reply is ever interpreted, and
 * a link opens only when the End User follows it. A model can write its
 * answer twice, parted by the mark that ends its thinking: only what follows
 * the last mark is the answer. A link without an address of its own, such as
 * /help/latency, opens on the site. A phone number is a link that calls it.
 */
export function RichText({ text, site }: { text: string; site?: string }) {
  const answer = answerOf(text);
  const links = { site, phones: new Map(phoneNumbersIn(answer).map((phone) => [phone.text, phone.href])) };
  return (
    <>
      {blocksOf(answer).map((block, index) => (
        <BlockView key={index} block={block} links={links} />
      ))}
    </>
  );
}
