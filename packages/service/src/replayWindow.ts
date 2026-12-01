import { replayWindowSize } from "@usewisp/embed-protocol/channelConstants";

export type WindowDecision = "ok" | "tooOld" | "replayed";

export interface ReplayWindow {
  check: (counter: number) => WindowDecision;
  checkAndRecord: (counter: number) => WindowDecision;
}

const size = BigInt(replayWindowSize);
const mask = (1n << size) - 1n;

/*
 * Keeps the highest accepted counter and a bitmap of the WINDOW counters
 * below it: bit d - 1 is set when counter highest - d was accepted. Moving
 * highest up shifts the bitmap and marks the previous highest.
 */
export function createReplayWindow(): ReplayWindow {
  let highest: number | undefined;
  let accepted = 0n;
  const check = (counter: number): WindowDecision => {
    if (highest === undefined || counter > highest) {
      return "ok";
    }
    const offset = highest - counter;
    if (offset === 0) {
      return "replayed";
    }
    if (offset > replayWindowSize) {
      return "tooOld";
    }
    if (((accepted >> BigInt(offset - 1)) & 1n) === 1n) {
      return "replayed";
    }
    return "ok";
  };
  const record = (counter: number) => {
    if (highest === undefined) {
      highest = counter;
      return;
    }
    if (counter < highest) {
      accepted |= 1n << BigInt(highest - counter - 1);
      return;
    }
    const shift = counter - highest;
    let shifted = 0n;
    if (shift <= replayWindowSize) {
      shifted = ((accepted << BigInt(shift)) | (1n << BigInt(shift - 1))) & mask;
    }
    accepted = shifted;
    highest = counter;
  };
  return {
    check,
    checkAndRecord: (counter) => {
      const decision = check(counter);
      if (decision === "ok") {
        record(counter);
      }
      return decision;
    },
  };
}
