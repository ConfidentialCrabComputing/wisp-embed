import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Shape } from "./types.js";

const promptDirectory = path.join(import.meta.dirname, "..", "prompts");

function load(name: string): string {
  return readFileSync(path.join(promptDirectory, name), "utf8").trim();
}

export function templateFor(shape: Shape): string {
  const parts = [load("assistant.md")];
  if (shape === "router") {
    parts.push(load("router.md"));
  }
  return parts.join("\n\n");
}

export function systemPrompt(shape: Shape): string {
  return `${load("service.md")}\n\n${templateFor(shape)}`;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function promptHashes(): Record<Shape | "service", string> {
  return { service: sha256(load("service.md")), router: sha256(systemPrompt("router")), direct: sha256(systemPrompt("direct")) };
}

export function filesHash(root: string, relativePaths: string[]): string {
  const hash = createHash("sha256");
  for (const file of [...relativePaths].sort()) {
    hash.update(file).update(readFileSync(path.join(root, file)));
  }
  return hash.digest("hex");
}
