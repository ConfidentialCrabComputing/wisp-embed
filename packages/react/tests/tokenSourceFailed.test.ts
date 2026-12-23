import { describe, expect, it, vi } from "vitest";
import { SessionTokenSourceError } from "@usewisp/embed-sdk/client";
import { createConversationController } from "../src/conversationController.js";

describe("tokenSourceFailed", () => {
  it("cancels a dictation under way", () => {
    const controller = createConversationController();
    const cancel = vi.spyOn(controller.dictation, "cancel");
    controller.tokenSourceFailed(new SessionTokenSourceError("signedOut"));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
