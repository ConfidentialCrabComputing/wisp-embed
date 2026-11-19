import { vi } from "vitest";

const realSetTimeout = globalThis.setTimeout.bind(globalThis);

export async function realTurns(count = 5): Promise<void> {
  for (let turn = 0; turn < count; turn += 1) {
    await new Promise((resolve) => realSetTimeout(resolve, 0));
  }
}

export async function advance(milliseconds: number, step = Math.max(50, Math.ceil(milliseconds / 100))): Promise<void> {
  await realTurns(20);
  for (let elapsed = 0; elapsed < milliseconds; elapsed += step) {
    await vi.advanceTimersByTimeAsync(Math.min(step, milliseconds - elapsed));
    await realTurns();
  }
}
