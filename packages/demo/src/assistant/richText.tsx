import type { ReactNode } from "react";

type BlockKind = "paragraph" | "list" | "source";

interface Block {
  kind: BlockKind;
  lines: string[];
}

function inline(text: string): ReactNode[] {
  return text
    .split(/(\*\*[^*]+\*\*)/g)
    .filter((part) => part.length > 0)
    .map((part, index) => {
      if (part.startsWith("**") && part.endsWith("**")) {
        return <strong key={index}>{part.slice(2, -2)}</strong>;
      }
      return <span key={index}>{part}</span>;
    });
}

function kindOf(line: string): BlockKind {
  if (line.startsWith("- ")) {
    return "list";
  }
  if (line.startsWith("Source: ")) {
    return "source";
  }
  return "paragraph";
}

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  for (const line of text.split("\n").map((part) => part.trim())) {
    const kind = kindOf(line);
    const last = blocks.at(-1);
    if (line.length === 0) {
      continue;
    }
    if (kind === "list" && last?.kind === "list") {
      last.lines.push(line.slice(2));
      continue;
    }
    if (kind === "list") {
      blocks.push({ kind, lines: [line.slice(2)] });
      continue;
    }
    blocks.push({ kind, lines: [line] });
  }
  return blocks;
}

function SourceChip({ line }: { line: string }) {
  const [, heading = line, fileName = ""] = /^Source: (.+) \((.+)\)$/.exec(line) ?? [];
  return (
    <div className="wisp-source">
      <span className="wisp-source-label">Knowledge Base</span>
      <span className="wisp-source-heading">{heading}</span>
      <span className="wisp-source-file">{fileName}</span>
    </div>
  );
}

export function RichText({ text }: { text: string }) {
  return (
    <>
      {blocksOf(text).map((block, index) => {
        if (block.kind === "list") {
          return (
            <ul key={index}>
              {block.lines.map((line, item) => (
                <li key={item}>{inline(line)}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === "source") {
          return <SourceChip key={index} line={block.lines[0] ?? ""} />;
        }
        return <p key={index}>{inline(block.lines[0] ?? "")}</p>;
      })}
    </>
  );
}
