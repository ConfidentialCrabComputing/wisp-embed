import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { ConversationProvider } from "../src/conversationProvider.js";
import { useConversation } from "../src/useConversation.js";
import type { FakeService } from "./helpers.js";

export const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
export const existingID = "00000000-0000-4000-8000-00000000000d";
export const posts = (service: FakeService) => service.requests.filter((request) => request.method === "POST");
export const png = new Blob([Uint8Array.from(imageFixtures.png)], { type: "image/png" });

export function switchable(first: FakeService) {
  let fetcher = first.fetch;
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" getSessionToken={async () => ({ token: "wst_test", expiresIn: 900 })} fetch={fetcher} verification="off">
        {children}
      </ConversationProvider>
    );
  }
  const view = renderHook(() => useConversation(), { wrapper: Wrapper });
  return {
    ...view,
    replace: (next: FakeService) => {
      fetcher = next.fetch;
      view.rerender();
    },
  };
}
