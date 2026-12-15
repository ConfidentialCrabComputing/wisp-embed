import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { sseFrame } from "@usewisp/embed-protocol/sse";
import { afterEach, describe, expect, it } from "vitest";
import { installFakeMicrophone } from "../../sdk/tests/helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "../../sdk/tests/helpers/fakeMicrophone.js";
import { DictationComposer } from "../examples/guidePanels.js";
import { fakeService, providerFor } from "./helpers.js";

let microphone: FakeMicrophone | undefined;

afterEach(() => {
  microphone?.uninstall();
  microphone = undefined;
});

function realtimeService() {
  const service = fakeService();
  service.dictation = true;
  let finalReady: () => void = () => undefined;
  const final = new Promise<void>((resolve) => (finalReady = resolve));
  service.realtime = (request) => {
    if (request.path.endsWith("/events")) {
      const encoder = new TextEncoder();
      return new Response(
        new ReadableStream<Uint8Array>({
          start: async (controller) => {
            controller.enqueue(encoder.encode(sseFrame("1", JSON.stringify({ type: "partial", eventID: 1, offset: 0, text: "Bonjour" }))));
            await final;
            controller.enqueue(encoder.encode(sseFrame("2", JSON.stringify({ type: "final", eventID: 2, text: "Bonjour", confirmed: false }))));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    if (request.path.endsWith("/stop")) {
      finalReady();
    }
    if (request.method === "PUT" && /realtime-dictations\/[^/]+$/.test(request.path)) {
      return Response.json({ acceptanceID: "7b0c6a52-8f4e-4a8e-9a43-0d5f3f6b2c11" });
    }
    return new Response(null, { status: 204 });
  };
  return service;
}

describe("the DictationComposer of the dictation guide", () => {
  it("shows the partial text read-only, appends a cut final text, and keeps Send off until the End User confirms it", async () => {
    const sent: string[] = [];
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(
      <DictationComposer
        language="fr"
        send={async (text) => {
          sent.push(text);
        }}
      />,
      { wrapper: providerFor(realtimeService()) },
    );
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: "Note:" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
    });
    await waitFor(() => expect(input.value).toBe("Note: Bonjour"));
    expect([input.readOnly, send.disabled]).toEqual([true, true]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    });
    await waitFor(() => expect(input.readOnly).toBe(false));
    expect([input.value, send.disabled]).toEqual(["Note: Bonjour", true]);
    fireEvent.click(screen.getByRole("button", { name: "confirm it" }));
    expect(send.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(send);
    });
    expect([sent, input.value]).toEqual([["Note: Bonjour"], ""]);
  });
});
