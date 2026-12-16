import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useConversation } from "../src/useConversation.js";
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
        return true;
      }}
    />
  );
}

async function dictate(): Promise<void> {
  const button = await screen.findByRole("button", { name: "Dictate" });
  await act(async () => {
    fireEvent.click(button);
  });
  await waitFor(() => expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy());
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  });
  await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).readOnly).toBe(false));
}

function realtimeService(text = "Bonjour", ending: Record<string, unknown> = { type: "final", text, confirmed: false }) {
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
            controller.enqueue(encoder.encode(sseFrame("2", JSON.stringify({ ...ending, eventID: 2 }))));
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
          return true;
        }}
      />,
      { wrapper: providerFor(realtimeService()) },
    );
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: "Note:" } });
    const dictateButton = await screen.findByRole("button", { name: "Dictate" });
    await act(async () => {
      fireEvent.click(dictateButton);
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
    view.rerender(<Page shown language="it" sent={[]} />);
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

  it("cuts a clip transcript at a word boundary to the room left in the message and asks the End User to check it", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "merci ".repeat(30) }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="it" sent={[]} />, { wrapper: providerFor(service) });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "a".repeat(maxMessageBytes - 100) } });
    await dictate();
    expect([input.value === `${"a".repeat(maxMessageBytes - 100)} ${"merci ".repeat(16)}`, screen.getByText(/Part of the dictation may be missing/) !== null]).toEqual([true, true]);
  });

  it("adds no separator when no dictated text fits in the message", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "éé" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="it" sent={[]} />, { wrapper: providerFor(service) });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    const full = "a".repeat(maxMessageBytes - 2);
    fireEvent.change(input, { target: { value: full } });
    await dictate();
    expect([input.value === full, screen.getByText(/Part of the dictation may be missing/) !== null]).toEqual([true, true]);
  });

  it("turns Dictate off while a message is being sent", async () => {
    let delivered: (taken: boolean) => void = () => undefined;
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<DictationComposer language="fr" send={() => new Promise<boolean>((resolve) => (delivered = resolve))} />, { wrapper: providerFor(realtimeService()) });
    const dictateButton = (await screen.findByRole("button", { name: "Dictate" })) as HTMLButtonElement;
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Bonjour" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(dictateButton.disabled).toBe(true);
    await act(async () => {
      delivered(true);
    });
    expect([dictateButton.disabled, (screen.getByRole("textbox") as HTMLTextAreaElement).value]).toEqual([false, ""]);
  });

  it("cuts a clip transcript between graphemes, never inside one", async () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const service = realtimeService();
    service.others.push(() => Response.json({ text: family.repeat(2) }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="it" sent={[]} />, { wrapper: providerFor(service) });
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
    render(<Page shown language="it" sent={[]} />, { wrapper: providerFor(service) });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Note:" } });
    await dictate();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Note: merci");
  });

  it("tells the End User when the dictation is refused", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]), grant: () => Promise.reject(new Error("denied")) });
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(realtimeService()) });
    const dictateButton = await screen.findByRole("button", { name: "Dictate" });
    await act(async () => {
      fireEvent.click(dictateButton);
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Dictation refused (microphoneDenied)"));
  });

  it("tells the End User when a realtime dictation fails before any text", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(realtimeService("", { type: "failed", reason: "providerFailed" })) });
    await dictate();
    expect(screen.getByRole("alert").textContent).toBe("Dictation stopped (providerFailed)");
  });

  it("keeps a full message of dictated text whole when the input is empty", async () => {
    const full = "a".repeat(maxMessageBytes);
    const service = realtimeService();
    service.others.push(() => Response.json({ text: full }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="it" sent={[]} />, { wrapper: providerFor(service) });
    await dictate();
    expect([(screen.getByRole("textbox") as HTMLTextAreaElement).value === full, screen.queryByText(/Part of the dictation may be missing/)]).toEqual([true, null]);
  });

  it("shows no Dictate button when the Assistant has dictation off", async () => {
    function Loaded() {
      if (!useConversation().capabilities) {
        return null;
      }
      return <p>loaded</p>;
    }
    const service = realtimeService();
    service.dictation = false;
    render(
      <>
        <Loaded />
        <Page shown language="fr" sent={[]} />
      </>,
      { wrapper: providerFor(service) },
    );
    await screen.findByText("loaded");
    expect(screen.queryByRole("button", { name: "Dictate" })).toBe(null);
  });

  it("turns Dictate off when the message has no room left", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(realtimeService()) });
    const dictateButton = (await screen.findByRole("button", { name: "Dictate" })) as HTMLButtonElement;
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "a".repeat(maxMessageBytes) } });
    expect(dictateButton.disabled).toBe(true);
  });

  it("adds no space before text dictated in Japanese", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "こんにちは" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="ja_JP" sent={[]} />, { wrapper: providerFor(service) });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "メモ：" } });
    await dictate();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("メモ：こんにちは");
  });

  it("asks the End User to check a text whose capture was incomplete, without saying the dictation stopped", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]), flushLost: true });
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(realtimeService("Bonjour", { type: "final", text: "Bonjour", confirmed: true })) });
    await dictate();
    await waitFor(() => expect(screen.getByText(/Part of the dictation may be missing/)).toBeTruthy());
    expect([(screen.getByRole("textbox") as HTMLTextAreaElement).value, screen.queryByRole("alert")]).toEqual(["Bonjour", null]);
  });

  it("hides the refusal once the End User edits the text", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]), grant: () => Promise.reject(new Error("denied")) });
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(realtimeService()) });
    const dictateButton = await screen.findByRole("button", { name: "Dictate" });
    await act(async () => {
      fireEvent.click(dictateButton);
    });
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Hello" } });
    expect(screen.queryByRole("alert")).toBe(null);
  });

  it("turns Send off when the typed text is longer than a message", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(realtimeService()) });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "a".repeat(maxMessageBytes + 1) } });
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("appends a clip transcript when the language is not a valid tag", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "merci" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="" sent={[]} />, { wrapper: providerFor(service) });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Note:" } });
    await dictate();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Note: merci");
  });

  it("adds no space before text dictated in Thai", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "ครับ" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="th" sent={[]} />, { wrapper: providerFor(service) });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "สวัสดี" } });
    await dictate();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("สวัสดีครับ");
  });

  it("hides the stop notice once the End User confirms the text", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(realtimeService("Bonjour", { type: "failed", reason: "providerFailed" })) });
    await dictate();
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "confirm it" }));
    expect(screen.queryByRole("alert")).toBe(null);
  });

  it("adds no space before text dictated in Cantonese", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "多謝" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="yue-HK" sent={[]} />, { wrapper: providerFor(service) });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "你好" } });
    await dictate();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("你好多謝");
  });

  it("shows no separator for a partial text of only spaces", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    const service = realtimeService(" ");
    render(<Page shown language="fr" sent={[]} />, { wrapper: providerFor(service) });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Note:" } });
    const dictateButton = await screen.findByRole("button", { name: "Dictate" });
    await act(async () => {
      fireEvent.click(dictateButton);
    });
    await waitFor(() => expect(service.requests.some((request) => request.path.endsWith("/events"))).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect([input.readOnly, input.value]).toEqual([true, "Note:"]);
  });

  it("measures the room against the message limit the service gives", async () => {
    const service = realtimeService();
    service.messageBytes = 100;
    service.others.push(() => Response.json({ text: "merci ".repeat(30) }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="it" sent={[]} />, { wrapper: providerFor(service) });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "a".repeat(87) } });
    await dictate();
    expect(input.value).toBe(`${"a".repeat(87)} merci merci `);
  });

  it("keeps the draft when the service does not take the message", async () => {
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<DictationComposer language="fr" send={async () => false} />, { wrapper: providerFor(realtimeService()) });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Bonjour" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(input.value).toBe("Bonjour");
  });

  it("cuts the first word between graphemes when no whole word fits", async () => {
    const service = realtimeService();
    service.others.push(() => Response.json({ text: "Wunderbar" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page shown language="it" sent={[]} />, { wrapper: providerFor(service) });
    const input = screen.getByRole("textbox") as HTMLTextAreaElement;
    const typed = "a".repeat(maxMessageBytes - 7);
    fireEvent.change(input, { target: { value: typed } });
    await dictate();
    expect([input.value === `${typed} Wunder`, screen.getByText(/Part of the dictation may be missing/) !== null]).toEqual([true, true]);
  });
});
