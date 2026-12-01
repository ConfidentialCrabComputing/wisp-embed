import type { ReactNode } from "react";

type BlockKind = "paragraph" | "bullets" | "numbers";

interface Block {
  kind: BlockKind;
  lines: string[];
}

const bullet = /^[-*] (.*)$/;
const number = /^\d+[.)] (.*)$/;

function inline(text: string): ReactNode[] {
  return text
    .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
    .filter((part) => part.length > 0)
    .map((part, index) => {
      if (part.startsWith("**") && part.endsWith("**")) {
        return <strong key={index}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("`") && part.endsWith("`")) {
        return <code key={index}>{part.slice(1, -1)}</code>;
      }
      return <span key={index}>{part}</span>;
    });
}

function blockOf(line: string): Block {
  const bulleted = bullet.exec(line);
  if (bulleted) {
    return { kind: "bullets", lines: [bulleted[1] ?? ""] };
  }
  const numbered = number.exec(line);
  if (numbered) {
    return { kind: "numbers", lines: [numbered[1] ?? ""] };
  }
  return { kind: "paragraph", lines: [line] };
}

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  for (const line of text.split("\n").map((part) => part.trim())) {
    if (line.length === 0) {
      continue;
    }
    const block = blockOf(line);
    const last = blocks.at(-1);
    if (block.kind !== "paragraph" && last?.kind === block.kind) {
      last.lines.push(...block.lines);
      continue;
    }
    blocks.push(block);
  }
  return blocks;
}

function items(lines: string[]): ReactNode[] {
  return lines.map((line, index) => <li key={index}>{inline(line)}</li>);
}

export function CopilotRichText({ text }: { text: string }) {
  return (
    <>
      {blocksOf(text).map((block, index) => {
        if (block.kind === "bullets") {
          return <ul key={index}>{items(block.lines)}</ul>;
        }
        if (block.kind === "numbers") {
          return <ol key={index}>{items(block.lines)}</ol>;
        }
        return <p key={index}>{inline(block.lines[0] ?? "")}</p>;
      })}
    </>
  );
}
