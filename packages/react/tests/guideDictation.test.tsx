import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { sseFrame } from "@usewisp/embed-protocol/sse";
import { afterEach, describe, expect, it } from "vitest";
import { installFakeMicrophone } from "../../sdk/tests/helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "../../sdk/tests/helpers/fakeMicrophone.js";
import { maxMessageBytes } from "@usewisp/embed-protocol/turn";
import { DictationComposer } from "../examples/guidePanels.js";
import { fakeService, providerFor } from "./helpers.js";

let microphone: FakeMicrophone | undefined;

afterEach(() => {
  microphone?.uninstall();
  microphone = undefined;
});

function Page(props: { shown: boolean; language: string; sent: string[] }) {
  if (!props.shown) {
    return null;
  }
  return (
    <DictationComposer
      language={props.language}
      send={async (text) => {
        props.sent.push(text);
      }}
    />
  );
}

async function dictate(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy());
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  });
  await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).readOnly).toBe(false));
}

function realtimeService(text = "Bonjour") {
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
            controller.enqueue(encoder.encode(sseFrame("1", JSON.stringify({ type: "partial", eventID: 1, offset: 0, text }))));
            await final;
            controller.enqueue(encoder.encode(sseFrame("2", JSON.stringify({ type: "final", eventID: 2, text, confirmed: false }))));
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

  it("keeps Send off after a later confirmed dictation until the End User confirms the earlier cut text", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "merci" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    const view = render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(service) });
    await dictate();
    view.rerender(<Page shown language="en" sent={[]} />);
    await dictate();
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect([(screen.getByRole("textbox") as HTMLTextAreaElement).value, send.disabled]).toEqual(["Bonjour merci", true]);
  });

  it("does not append a dictation that ended before the composer mounted", async () => {
    const sent: string[] = [];
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    const view = render(<Page shown language="fr" sent={sent} />, { wrapper: providerFor(realtimeService()) });
    await dictate();
    fireEvent.click(screen.getByRole("button", { name: "confirm it" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    view.rerender(<Page shown={false} language="fr" sent={sent} />);
    view.rerender(<Page shown language="fr" sent={sent} />);
    expect([sent, (screen.getByRole("textbox") as HTMLTextAreaElement).value]).toEqual([["Bonjour"], ""]);
  });

  it("cuts a clip transcript to the room left in the message and asks the End User to check it", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "é".repeat(80) }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="en" sent={[]} />, { wrapper: providerFor(service) });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "a".repeat(maxMessageBytes - 100) } });
    await dictate();
    expect([new TextEncoder().encode(input.value).length, input.value.endsWith(" " + "é".repeat(49)), screen.getByText(/Part of the dictation may be missing/) !== null]).toEqual([maxMessageBytes - 1, true, true]);
  });

  it("adds no separator when no dictated text fits in a full message", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "merci" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="en" sent={[]} />, { wrapper: providerFor(service) });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    const full = "a".repeat(maxMessageBytes);
    fireEvent.change(input, { target: { value: full } });
    await dictate();
    expect([input.value === full, screen.getByText(/Part of the dictation may be missing/) !== null]).toEqual([true, true]);
  });

  it("turns Dictate off while a message is being sent", async () => {
    let delivered: () => void = () => undefined;
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<DictationComposer language="fr" send={() => new Promise<void>((resolve) => (delivered = resolve))} />, { wrapper: providerFor(realtimeService()) });
    const dictateButton = screen.getByRole("button", { name: "Dictate" }) as HTMLButtonElement;
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Bonjour" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(dictateButton.disabled).toBe(true);
    await act(async () => {
      delivered();
    });
    expect([dictateButton.disabled, (screen.getByRole("textbox") as HTMLTextAreaElement).value]).toEqual([false, ""]);
  });

  it("cuts a clip transcript between graphemes, never inside one", async () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const service = realtimeService();
    service.others.push(() => Response.json({ text: family.repeat(2) }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="en" sent={[]} />, { wrapper: providerFor(service) });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    const typed = "a".repeat(maxMessageBytes - 29);
    fireEvent.change(input, { target: { value: typed } });
    await dictate();
    expect(input.value === `${typed} ${family}`).toBe(true);
  });

  it("keeps Send on when a realtime dictation ends with no text", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(realtimeService("")) });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Hello" } });
    await dictate();
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect([(screen.getByRole("textbox") as HTMLTextAreaElement).value, send.disabled, screen.queryByText(/Part of the dictation may be missing/)]).toEqual(["Hello", false, null]);
  });

  it("drops the leading space of a dictated text", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: " merci" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="en" sent={[]} />, { wrapper: providerFor(service) });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Note:" } });
    await dictate();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Note: merci");
  });

  it("tells the End User when the dictation is refused", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]), grant: () => Promise.reject(new Error("denied")) });
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(realtimeService()) });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Dictation refused (microphoneDenied)"));
  });
});
