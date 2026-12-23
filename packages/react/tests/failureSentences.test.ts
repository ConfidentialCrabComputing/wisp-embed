import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { streamFailureReasons } from "@usewisp/embed-protocol/turn";
import { defaultFailureSentences, failureSentence, fallbackFailureSentence } from "../src/failureSentences.js";

function documentedCodes(page: string, heading: string): string[] {
  const text = readFileSync(join(process.cwd(), "..", "..", "docs", "organizations", page), "utf8");
  expect(text.indexOf(heading)).toBeGreaterThanOrEqual(0);
  const section = text.slice(text.indexOf(heading), text.indexOf("\n## ", text.indexOf(heading) + 1));
  return section
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .flatMap((line) => [...(line.split("|")[1] ?? "").matchAll(/`([A-Za-z]+)`/g)].map((match) => match[1] ?? ""));
}

const localReasons = ["requestRejected", "responseLost", "streamBroken", "busy", "tooLarge", "channelFailed", "attestationFailed", "refused", "protocolError", "unauthenticated", "aborted", "interrupted"];

describe("failureSentence", () => {
  it("has its own sentence for every reason of a failed Turn", () => {
    const missing = [...streamFailureReasons, ...localReasons].filter((reason) => failureSentence(reason) === fallbackFailureSentence);
    expect(missing).toEqual([]);
  });

  it("gives the sentence of a refusal code, such as the message of the error status", () => {
    expect(failureSentence("originNotAllowed")).toBe(defaultFailureSentences.originNotAllowed);
    expect(failureSentence("turnInProgress")).toBe("An answer is already running in this conversation. Wait for it to end, then send again.");
  });

  it("has its own sentence for every refusal code of the guides", () => {
    const general = documentedCodes("statuses-and-errors.md", "## Refusal codes");
    const documents = documentedCodes("documents.md", "## Refusals");
    expect([general.length > 20, documents.length > 5]).toEqual([true, true]);
    const codes = [...general, ...documents];
    expect(codes.filter((code) => failureSentence(code) === fallbackFailureSentence)).toEqual([]);
  });

  it("has its own sentence for the image and media type refusals of reads and uploads", () => {
    expect([failureSentence("imageNotFound"), failureSentence("unsupportedMediaType")]).toEqual(["This image is no longer available.", "This file type is not accepted."]);
  });

  it("has its own sentence for each kind of SessionTokenSourceError", () => {
    expect([failureSentence("signedOut"), failureSentence("endUserChanged")]).toEqual(["You are signed out. Sign in again to use the assistant.", "You are signed in with another account now. This conversation was closed."]);
  });

  it("lets an override win over the default sentence, and keeps the defaults for the other codes", () => {
    const overrides = { modelFailed: "Le modèle s'est arrêté. Réessaie." };
    expect(failureSentence("modelFailed", overrides)).toBe("Le modèle s'est arrêté. Réessaie.");
    expect(failureSentence("contextTooLong", overrides)).toBe(defaultFailureSentences.contextTooLong);
    expect(failureSentence("myOwnCode", { myOwnCode: "Mine" })).toBe("Mine");
  });

  it("gives the fallback sentence for no code, an unknown code, and a key of the prototype", () => {
    expect([failureSentence(undefined), failureSentence("somethingNew"), failureSentence("toString"), failureSentence("constructor", {})]).toEqual([fallbackFailureSentence, fallbackFailureSentence, fallbackFailureSentence, fallbackFailureSentence]);
  });

  it("cannot be changed by the page", () => {
    expect(Object.isFrozen(defaultFailureSentences)).toBe(true);
  });
});
