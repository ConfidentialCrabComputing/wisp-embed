import type { ReactNode } from "react";
import { vi } from "vitest";
import type { Message } from "@usewisp/embed-react/conversationStore";

export interface FakeConversation {
  status: string;
  message?: string;
  retryAt?: string;
  limitScope?: string;
  messages: Message[];
  reply: string;
  isReplying: boolean;
  conversationID?: string;
  getID: () => string;
  startSession: ReturnType<typeof vi.fn>;
  endSession: ReturnType<typeof vi.fn>;
  sendUserMessage: ReturnType<typeof vi.fn>;
  listConversations: ReturnType<typeof vi.fn>;
  deleteConversation: ReturnType<typeof vi.fn>;
}

export interface ProviderProps {
  serviceURL: string;
  assistantID: string;
  browserKeyScope: string;
  verification?: "off";
  onBrowserKeyStorageUnavailable?: () => void;
  children: ReactNode;
}

export const fake = {
  providers: [] as ProviderProps[],
  tools: new Map<string, () => unknown>(),
  conversation: undefined as FakeConversation | undefined,
};

export function freshConversation(overrides: Partial<FakeConversation> = {}): FakeConversation {
  const conversation: FakeConversation = {
    status: "connected",
    messages: [],
    reply: "",
    isReplying: false,
    getID: () => conversation.conversationID ?? "",
    startSession: vi.fn((options?: { conversationID?: string }) => {
      conversation.conversationID = options?.conversationID ?? "c-new";
      return conversation.conversationID;
    }),
    endSession: vi.fn(),
    sendUserMessage: vi.fn(async () => ({ status: "completed" })),
    listConversations: vi.fn(async () => ({ conversations: [] })),
    deleteConversation: vi.fn(async () => undefined),
    ...overrides,
  };
  fake.conversation = conversation;
  return conversation;
}
