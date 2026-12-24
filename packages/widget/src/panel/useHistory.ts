import { useCallback, useRef, useState } from "react";
import type { ConversationControls } from "@usewisp/embed-react/conversationTypes";
import type { HistoryModel } from "./panelModel.js";

const empty: HistoryModel = { items: [], loaded: false, loading: false, failed: false, more: false };

export interface History {
  model: HistoryModel;
  load: () => Promise<boolean>;
  loadMore: () => Promise<boolean>;
  setProblem: (problem: string | undefined) => void;
}

export function useHistory(list: ConversationControls["listConversations"], onFailure: (error: unknown) => void): History {
  const [model, setModel] = useState(empty);
  const cursor = useRef<string>(undefined);
  const generation = useRef(0);
  const listing = useRef({ list, onFailure });
  listing.current = { list, onFailure };
  const read = useCallback(async (from: string | undefined) => {
    generation.current += 1;
    const mine = generation.current;
    setModel((shown) => ({ ...shown, loading: true, failed: false }));
    try {
      const page = await listing.current.list({ cursor: from });
      if (mine === generation.current) {
        cursor.current = page.nextCursor;
        setModel((shown) => {
          let items = page.conversations;
          if (from !== undefined) {
            items = [...shown.items, ...items];
          }
          return { ...shown, items, loaded: true, loading: false, failed: false, more: page.nextCursor !== undefined };
        });
      }
      return true;
    } catch (error) {
      if (mine === generation.current) {
        setModel((shown) => ({ ...shown, loading: false, failed: true }));
        listing.current.onFailure(error);
      }
      return false;
    }
  }, []);
  return {
    model,
    load: useCallback(() => read(undefined), [read]),
    loadMore: useCallback(() => read(cursor.current), [read]),
    setProblem: useCallback((problem) => setModel((shown) => ({ ...shown, problem })), []),
  };
}
