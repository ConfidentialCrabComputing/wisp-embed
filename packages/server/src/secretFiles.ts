import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { publicKeyOf } from "./signedRequests.js";

function syncDirectory(path: string): void {
  const descriptor = openSync(dirname(path), "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function reserveFile(path: string): number {
  if (existsSync(path)) {
    throw new Error(`${path} already exists`);
  }
  return openSync(path, "wx", 0o600);
}

/*
 * Writes every byte of the content to a reserved file, syncs it and its
 * folder, and closes it. writeSync may write fewer bytes than asked, so the
 * write loops until the end and fails when it stops making progress. On any
 * failure the partial file is removed.
 */
export function fillFile(descriptor: number, path: string, content: string): void {
  const bytes = Buffer.from(content);
  let failure: unknown;
  try {
    let written = 0;
    while (written < bytes.length) {
      const count = writeSync(descriptor, bytes, written, bytes.length - written);
      if (count <= 0) {
        throw new Error(`Could not write ${path}`);
      }
      written += count;
    }
    fsyncSync(descriptor);
  } catch (error) {
    failure = error;
  } finally {
    closeSync(descriptor);
  }
  if (failure !== undefined) {
    rmSync(path, { force: true });
    throw failure;
  }
  syncDirectory(path);
}

export function discardFile(descriptor: number, path: string): void {
  closeSync(descriptor);
  unlinkSync(path);
}

export function writePrivateKey(path: string, privateKey: string, publicKey: string): void {
  fillFile(reserveFile(path), path, privateKey);
  let matches = false;
  try {
    matches = publicKeyOf(readFileSync(path, "utf8")) === publicKey;
  } finally {
    if (!matches) {
      rmSync(path, { force: true });
    }
  }
  if (!matches) {
    throw new Error(`${path} does not hold the expected private key`);
  }
}

export function moveFile(from: string, to: string): void {
  renameSync(from, to);
  syncDirectory(to);
}
