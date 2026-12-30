import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { sseFrame } from "@usewisp/embed-protocol/sse";
import { useEffect } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { installFakeMicrophone } from "../../sdk/tests/helpers/fakeMicrophone.js";
import type { FakeMicrophone } from "../../sdk/tests/helpers/fakeMicrophone.js";
import type { StatusValue } from "../src/conversationStatus.js";
import { useConversationStatus } from "../src/useConversationStatus.js";
import { useDictation } from "../src/useDictation.js";
import type { UseDictationValue } from "../src/useDictation.js";
import { fakeService, providerFor } from "./helpers.js";

let microphone: FakeMicrophone | undefined;

afterEach(() => {
  microphone?.uninstall();
  microphone = undefined;
});

const seen: Record<string, UseDictationValue | undefined> = {};

function Field({ name }: { name: string }) {
  seen[name] = useDictation();
  return <input readOnly value={seen[name]?.text ?? ""} aria-label={name} />;
}

function Page({ second }: { second: boolean }) {
  return (
    <>
      <Field name="first" />
      {second && <Field name="second" />}
    </>
  );
}

describe("useDictation", () => {
  it("refuses dictationOff without asking for the microphone when the Assistant has dictation off", async () => {
    const service = fakeService();
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page second={false} />, { wrapper: providerFor(service) });
    let result: unknown;
    await act(async () => {
      result = await seen.first?.start();
    });
    expect([result, seen.first?.result, seen.first?.status, microphone.requests]).toEqual([{ kind: "refused", reason: "dictationOff" }, { kind: "refused", reason: "dictationOff" }, "idle", 0]);
  });

  it("records, shows the level, puts the text in the field, clears it on a new start, and is cancelled only by the unmount of the component that started it", async () => {
    const service = fakeService();
    service.dictation = true;
    service.others.push(() => Response.json({ text: "Create a payment link" }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]), level: 0.4 });
    const view = render(<Page second />, { wrapper: providerFor(service) });
    await act(async () => {
      expect(await seen.first?.start()).toBeUndefined();
    });
    await waitFor(() => expect(seen.second?.status).toBe("recording"));
    await act(async () => {
      expect(await seen.second?.start()).toBeUndefined();
    });
    await waitFor(() => expect(seen.first?.inputLevel).toBeGreaterThan(0));
    expect(seen.first?.getInputVolume()).toBe(seen.first?.inputLevel);
    view.rerender(<Page second={false} />);
    expect(seen.first?.status).toBe("recording");
    act(() => {
      seen.first?.stop();
    });
    await waitFor(() => expect(seen.first?.status).toBe("idle"));
    expect([seen.first?.text, (view.getByLabelText("first") as HTMLInputElement).value]).toEqual(["Create a payment link", "Create a payment link"]);
    await act(async () => {
      await seen.first?.start();
    });
    expect(seen.first?.text).toBe("");
    const stopped = microphone.stoppedTracks;
    view.unmount();
    expect(microphone.stoppedTracks).toBeGreaterThan(stopped);
  });

  it("shows a busy transcription as unavailable until the retry time it gave", async () => {
    const service = fakeService();
    service.dictation = true;
    service.others.push(() => Response.json({ error: "busy" }, { status: 503, headers: { "retry-after": "5" } }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    let status: StatusValue | undefined;
    function Status() {
      status = useConversationStatus();
      return null;
    }
    render(
      <>
        <Page second={false} />
        <Status />
      </>,
      { wrapper: providerFor(service) },
    );
    await act(async () => {
      await seen.first?.start();
    });
    await waitFor(() => expect(seen.first?.status).toBe("recording"));
    act(() => {
      seen.first?.stop();
    });
    await waitFor(() => expect(seen.first?.result).toMatchObject({ kind: "refused", reason: "busy", retryAt: expect.any(String) }));
    expect(status).toEqual({ status: "unavailable", retryAt: expect.any(String) });
  });

  it("keeps the retry time of a spent daily allowance on a refused clip without changing the Conversation status", async () => {
    const service = fakeService();
    service.dictation = true;
    const retryAt = "2026-12-30T00:00:00.000Z";
    service.others.push(() => Response.json({ error: "dictationBudgetExhausted", retryAt }, { status: 429, headers: { "retry-after": "3600" } }));
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    const statuses: StatusValue[] = [];
    function Status() {
      statuses.push(useConversationStatus());
      return null;
    }
    render(
      <>
        <Page second={false} />
        <Status />
      </>,
      { wrapper: providerFor(service) },
    );
    const before = statuses.at(-1);
    await act(async () => {
      await seen.first?.start();
    });
    await waitFor(() => expect(seen.first?.status).toBe("recording"));
    act(() => {
      seen.first?.stop();
    });
    await waitFor(() => expect(seen.first?.result).toEqual({ kind: "refused", reason: "dictationBudgetExhausted", retryAt }));
    expect(statuses.at(-1)).toEqual(before);
  });

  it("ends a realtime dictation at a spent allowance with its text not confirmed, no reason and the retry time, without changing the Conversation status", async () => {
    const service = fakeService();
    service.dictation = true;
    const retryAt = "2026-12-30T00:00:00.000Z";
    service.realtime = (request) => {
      if (request.path.endsWith("/events")) {
        const frames = [
          sseFrame("1", JSON.stringify({ type: "limit", eventID: 1, retryAt })),
          sseFrame("2", JSON.stringify({ type: "commit", eventID: 2 })),
          sseFrame("3", JSON.stringify({ type: "final", eventID: 3, text: "", confirmed: false })),
        ];
        return new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } });
      }
      if (request.method === "PUT" && /realtime-dictations\/[^/]+$/.test(request.path)) {
        return Response.json({ acceptanceID: "7b0c6a52-8f4e-4a8e-9a43-0d5f3f6b2c11" });
      }
      return new Response(null, { status: 204 });
    };
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    const statuses: StatusValue[] = [];
    function Status() {
      statuses.push(useConversationStatus());
      return null;
    }
    render(
      <>
        <Page second={false} />
        <Status />
      </>,
      { wrapper: providerFor(service) },
    );
    const before = statuses.at(-1);
    await act(async () => {
      await seen.first?.start({ language: "fr", roomBytes: 3_000 });
    });
    await waitFor(() => expect(seen.first?.status).toBe("idle"));
    expect(seen.first?.result).toEqual({ kind: "text", text: "", confirmed: false, retryAt });
    expect([seen.first?.text, seen.first?.confirmed]).toEqual(["", false]);
    expect(statuses.at(-1)).toEqual(before);
  });

  it("records when a child starts dictating in its first effect, before the provider attaches its client", async () => {
    const service = fakeService();
    service.dictation = true;
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    let status = "";
    function AutoStart() {
      const dictation = useDictation();
      status = dictation.status;
      const { start } = dictation;
      useEffect(() => {
        void start();
      }, [start]);
      return null;
    }
    render(<AutoStart />, { wrapper: providerFor(service, { strict: true }) });
    await waitFor(() => expect(status).toBe("recording"));
  });

  it("records a clip when onClick={start} passes its click event, even with realtime on", async () => {
    const service = fakeService();
    service.dictation = true;
    service.others.push(() => Response.json({ text: "from the clip" }));
    const realtime: string[] = [];
    service.realtime = (request) => {
      realtime.push(request.path);
      return new Response(null, { status: 204 });
    };
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    let status = "";
    function Button() {
      const dictation = useDictation();
      status = dictation.status;
      return (
        <>
          <button type="button" onClick={dictation.start}>
            Dictate
          </button>
          <button type="button" onClick={dictation.stop}>
            Stop
          </button>
          <output>{dictation.text}</output>
        </>
      );
    }
    const view = render(<Button />, { wrapper: providerFor(service) });
    fireEvent.click(view.getByText("Dictate"));
    await waitFor(() => expect(status).toBe("recording"));
    fireEvent.click(view.getByText("Stop"));
    await waitFor(() => expect(view.getByText("from the clip")).toBeTruthy());
    expect(realtime).toEqual([]);
  });

  it("passes the language and the room, shows the partial text while capturing, and keeps a cut final text not confirmed", async () => {
    const service = fakeService();
    service.dictation = true;
    let finalReady: () => void = () => undefined;
    const final = new Promise<void>((resolve) => (finalReady = resolve));
    const starts: string[] = [];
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
        starts.push(request.body);
        return Response.json({ acceptanceID: "7b0c6a52-8f4e-4a8e-9a43-0d5f3f6b2c11" });
      }
      return new Response(null, { status: 204 });
    };
    microphone = installFakeMicrophone({ bytes: new Uint8Array([1, 2, 3]) });
    render(<Page second={false} />, { wrapper: providerFor(service) });
    await act(async () => {
      await seen.first?.start({ language: "fr-CA", roomBytes: 3_000 });
    });
    await waitFor(() => expect(seen.first?.partialText).toBe("Bonjour"));
    expect([seen.first?.capturing, starts]).toEqual([true, [JSON.stringify({ language: "fr", roomBytes: 3_000 })]]);
    act(() => {
      seen.first?.stop();
    });
    await waitFor(() => expect(seen.first?.status).toBe("idle"));
    expect([seen.first?.text, seen.first?.confirmed, seen.first?.capturing]).toEqual(["Bonjour", false, false]);
  });
});
