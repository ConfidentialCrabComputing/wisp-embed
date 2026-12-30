import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@usewisp/embed-react/conversationStore";
import { WalletConversation } from "../src/WalletConversation.js";
import { demoWallets } from "../src/wallets.js";
import type { Wallet } from "../src/wallets.js";
import { fake, freshConversation } from "./fakeReact.js";

vi.mock("@usewisp/embed-react/useConversation", () => ({ useConversation: () => fake.conversation }));
vi.mock("@usewisp/embed-react/useConversationClientTool", () => ({
  useConversationClientTool: (name: string, handler: () => unknown) => fake.tools.set(name, handler),
}));

const ada = demoWallets[0] as Wallet;
const summary = (conversationID: string, title: string | null) => ({ conversationID, title, createdAt: "2026-12-21T10:00:00Z", lastMessageAt: "2026-12-21T10:00:00Z" });

beforeEach(() => {
  fake.tools.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("WalletConversation", () => {
  it("registers getPortfolio for the connected wallet only", async () => {
    freshConversation();
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    expect(await fake.tools.get("getPortfolio")?.()).toMatchObject({ address: ada.address, source: "fixtures" });
  });

  it("lists, opens, pages and deletes the wallet's Conversations", async () => {
    const conversation = freshConversation({ conversationID: "c1" });
    conversation.listConversations
      .mockResolvedValueOnce({ conversations: [summary("c1", "Holdings"), summary("c2", null)], nextCursor: "n1" })
      .mockResolvedValueOnce({ conversations: [summary("c3", "Older")] })
      .mockResolvedValueOnce({ conversations: [summary("c1", "Holdings")] })
      .mockResolvedValueOnce({ conversations: [] });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    expect(await screen.findByRole("button", { name: "Holdings" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Untitled" }));
    expect(conversation.startSession).toHaveBeenCalledWith({ conversationID: "c2", cancelRunning: true });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByRole("button", { name: "Older" })).toBeTruthy();
    expect(conversation.listConversations).toHaveBeenLastCalledWith({ cursor: "n1" });
    fireEvent.click(screen.getByRole("button", { name: "Delete Untitled" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Untitled" })).toBeNull());
    expect(conversation.deleteConversation).toHaveBeenCalledWith("c2");
    fireEvent.click(screen.getByRole("button", { name: "Delete Holdings" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Holdings" })).toBeNull());
    expect(conversation.endSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(conversation.endSession).toHaveBeenCalledExactlyOnceWith({ cancelRunning: true });
  });

  it("keeps the open Conversation when its deletion fails", async () => {
    const conversation = freshConversation({ conversationID: "c1" });
    conversation.listConversations.mockResolvedValue({ conversations: [summary("c1", "Holdings")] });
    conversation.deleteConversation.mockRejectedValueOnce(new Error("offline"));
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete Holdings" }));
    expect(await screen.findByText("The Conversation was not deleted: offline")).toBeTruthy();
    expect(conversation.endSession).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Holdings" })).toBeTruthy();
  });

  it("drops a page that arrives after a newer listing started", async () => {
    const conversation = freshConversation();
    let answerMore: (page: unknown) => void = () => undefined;
    conversation.listConversations
      .mockResolvedValueOnce({ conversations: [summary("c1", "First")], nextCursor: "n1" })
      .mockReturnValueOnce(new Promise((resolve) => (answerMore = resolve)))
      .mockResolvedValueOnce({ conversations: [summary("c0", "Newest"), summary("c1", "First")], nextCursor: "n2" });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("button", { name: "Newest" })).toBeTruthy();
    await act(async () => answerMore({ conversations: [summary("c1", "First")] }));
    expect(screen.getAllByRole("button", { name: "First" })).toHaveLength(1);
  });

  it("keeps the refresh after a send and holds Load more until it ends", async () => {
    const conversation = freshConversation();
    let answerRefresh: (page: unknown) => void = () => undefined;
    let failStale: (error: Error) => void = () => undefined;
    conversation.listConversations
      .mockResolvedValueOnce({ conversations: [summary("c1", "First")], nextCursor: "n1" })
      .mockReturnValueOnce(new Promise((_, reject) => (failStale = reject)))
      .mockReturnValueOnce(new Promise((resolve) => (answerRefresh = resolve)));
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Load more" }) as HTMLButtonElement).disabled).toBe(true));
    await act(async () => failStale(new Error("offline")));
    expect(screen.queryByText(/did not load/)).toBeNull();
    await act(async () => answerRefresh({ conversations: [summary("c0", "Newest")] }));
    expect(screen.getByRole("button", { name: "Newest" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("asks for one more page at a time", async () => {
    const conversation = freshConversation();
    let answerMore: (page: unknown) => void = () => undefined;
    conversation.listConversations
      .mockResolvedValueOnce({ conversations: [summary("c1", "First")], nextCursor: "n1" })
      .mockReturnValueOnce(new Promise((resolve) => (answerMore = resolve)));
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    const button = await screen.findByRole("button", { name: "Load more" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(conversation.listConversations).toHaveBeenCalledTimes(2);
    await act(async () => answerMore({ conversations: [summary("c2", "Second")] }));
    expect(screen.getAllByRole("button", { name: "Second" })).toHaveLength(1);
  });

  it("sends no question of spaces and keeps what was typed during a failed Turn", async () => {
    const conversation = freshConversation();
    let failTurn: (error: Error) => void = () => undefined;
    conversation.sendUserMessage.mockReturnValueOnce(new Promise((_, reject) => (failTurn = reject)));
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    const input = screen.getByLabelText("Your question") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "   " } });
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    expect(conversation.sendUserMessage).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "A" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.change(input, { target: { value: "B" } });
    await act(async () => failTurn(new Error("closed")));
    expect(input.value).toBe("B");
  });

  it("says the history is empty only once it has loaded", async () => {
    const conversation = freshConversation();
    conversation.listConversations.mockRejectedValueOnce(new Error("offline"));
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    expect(screen.queryByText("No Conversation yet for this wallet.")).toBeNull();
    expect(await screen.findByText("The history did not load: offline")).toBeTruthy();
    expect(screen.queryByText("No Conversation yet for this wallet.")).toBeNull();
  });

  it("starts a Conversation on the first message and lists it after the answer", async () => {
    const conversation = freshConversation();
    conversation.listConversations.mockResolvedValueOnce({ conversations: [] }).mockResolvedValueOnce({ conversations: [summary("c-new", "Holdings")] });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    expect(await screen.findByText("No Conversation yet for this wallet.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "What do I hold?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("button", { name: "Holdings" })).toBeTruthy();
    expect(conversation.startSession).toHaveBeenCalledOnce();
    expect(conversation.sendUserMessage).toHaveBeenCalledWith("What do I hold?");
  });

  it("shows what each tool call sent to the Assistant", async () => {
    const messages: Message[] = [
      { key: "u", source: "currentClient", role: "user", text: "What do I hold?", images: [], documents: [] },
      {
        key: "t",
        source: "currentClient",
        role: "tools",
        text: "",
        outstanding: false,
        calls: [
          { callID: "a", name: "getPortfolio", arguments: {}, outcome: { status: "ok", result: { address: ada.address, holdings: [] } } },
          { callID: "b", name: "getPortfolio", arguments: {}, outcome: { status: "error", message: "No browser wallet can read this balance" } },
          { callID: "c", name: "getPortfolio", arguments: {} },
        ],
      },
      { key: "a", source: "currentClient", role: "assistant", text: "You hold nothing." },
    ];
    freshConversation({ messages, isReplying: true, reply: "More soon" });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    expect(screen.getAllByText("getPortfolio: sent to the Assistant")).toHaveLength(2);
    expect(screen.getByText("getPortfolio: running")).toBeTruthy();
    expect(screen.getByText(/"address": "0xada0/)).toBeTruthy();
    expect(screen.getByText("No browser wallet can read this balance")).toBeTruthy();
    expect(screen.getByText("More soon")).toBeTruthy();
    await act(async () => undefined);
  });

  it("says when the server is not verified and sends nothing more", async () => {
    freshConversation({ status: "attestation_failed" });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    expect(screen.getByRole("alert").textContent).toContain("could not verify its server");
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Hi" } });
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => undefined);
  });

  it("gives the question back when the send fails before the Turn starts", async () => {
    const conversation = freshConversation();
    conversation.sendUserMessage.mockResolvedValueOnce({ status: "failed", reason: "cancelled" });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Long question" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect((screen.getByLabelText("Your question") as HTMLInputElement).value).toBe("Long question"));
  });

  it("loads the history again after a failed first listing", async () => {
    const conversation = freshConversation();
    conversation.listConversations.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ conversations: [summary("c1", "Holdings")] });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load the history again" }));
    expect(await screen.findByRole("button", { name: "Holdings" })).toBeTruthy();
    expect(screen.queryByText(/did not load/)).toBeNull();
  });

  it("gives the question back when a limit refuses it", async () => {
    const conversation = freshConversation();
    conversation.sendUserMessage.mockResolvedValueOnce({ status: "limit", scope: "assistantDay", retryAt: "2026-12-22T00:00:00.000Z" });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect((screen.getByLabelText("Your question") as HTMLInputElement).value).toBe("Hi"));
  });

  it("says when the history, a message or a deletion fails", async () => {
    const conversation = freshConversation();
    conversation.listConversations
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ conversations: [summary("c1", "Holdings")], nextCursor: "n1" })
      .mockRejectedValueOnce(new Error("offline again"));
    conversation.sendUserMessage.mockRejectedValueOnce(new Error("closed"));
    conversation.deleteConversation.mockRejectedValueOnce(new Error("gone"));
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    expect(await screen.findByText("The history did not load: offline")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Hi" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("The message was not sent: closed")).toBeTruthy();
    expect((screen.getByLabelText("Your question") as HTMLInputElement).value).toBe("Hi");
    await screen.findByRole("button", { name: "Holdings" });
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("The history did not load: offline again")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete Holdings" }));
    expect(await screen.findByText("The Conversation was not deleted: gone")).toBeTruthy();
  });

  it("says why a Turn failed and when the service is unavailable", async () => {
    const messages: Message[] = [{ key: "a", source: "currentClient", role: "assistant", text: "Partial", failure: "modelFailed" }];
    freshConversation({ status: "error", message: "modelFailed", messages });
    const view = render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    expect(screen.getByRole("alert").textContent).toBe("The last request to the assistant failed: modelFailed");
    expect(screen.getByText("The answer stopped: modelFailed")).toBeTruthy();
    await act(async () => undefined);
    view.unmount();
    freshConversation({ status: "unavailable" });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    expect(screen.getByRole("alert").textContent).toContain("unavailable for now");
    await act(async () => undefined);
  });

  it("explains a shared budget refusal and allows sending again at retryAt", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(Date.parse("2026-12-21T23:59:58Z"));
    freshConversation({ status: "limit", limitScope: "assistantDay", retryAt: "2026-12-22T00:00:00.000Z" });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    await act(async () => undefined);
    expect(screen.getByRole("alert").textContent).toBe(`This site's assistant used its shared budget for today. You can ask again at ${new Date("2026-12-22T00:00:00.000Z").toLocaleString("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })}.`);
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Again" } });
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(2_100));
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("allows sending again at a retryAt further away than one timer can wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(Date.parse("2026-12-01T00:00:00Z"));
    freshConversation({ status: "limit", limitScope: "assistantMonth", retryAt: "2027-01-01T00:00:00.000Z" });
    render(<WalletConversation wallet={ada} source="fixtures" provider={undefined} />);
    await act(async () => undefined);
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "Again" } });
    await act(async () => vi.advanceTimersByTime(2 ** 31 - 1));
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => vi.advanceTimersByTime(31 * 86_400_000 - (2 ** 31 - 1) + 1_000));
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
