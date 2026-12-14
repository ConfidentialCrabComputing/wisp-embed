import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

interface Page {
  data: {
    publicUserData: {
      userId: string;
      firstName: string | null;
      lastName: string | null;
      identifier: string;
    };
  }[];
  hasNextPage: boolean;
  isFetching: boolean;
  fetchNext: () => void;
}

const clerk = vi.hoisted(() => ({
  pages: 1,
  total: 2,
  listeners: new Set<() => void>(),
}));

function member(index: number) {
  return {
    publicUserData: {
      userId: `user_${index}`,
      firstName: `Member${index}`,
      lastName: null,
      identifier: `m${index}@example.com`,
    },
  };
}

vi.mock("@clerk/react", async () => {
  const { useEffect, useState } = await import("react");
  return {
    useOrganization: (): { memberships: Page } => {
      const [, rerender] = useState(0);
      useEffect(() => {
        const listener = () => rerender((count) => count + 1);
        clerk.listeners.add(listener);
        return () => {
          clerk.listeners.delete(listener);
        };
      }, []);
      return {
        memberships: {
          data: Array.from({ length: clerk.pages * 100 }, (_, index) =>
            member(index),
          ),
          hasNextPage: clerk.pages < clerk.total,
          isFetching: false,
          fetchNext: () => {
            clerk.pages += 1;
            for (const listener of clerk.listeners) {
              listener();
            }
          },
        },
      };
    },
  };
});

const { useMemberNames } = await import("../src/memberNames.js");

afterEach(() => {
  cleanup();
});

describe("the names of the Members who created keys", () => {
  it("loads every page of Members, so a Member after the first 100 is named", async () => {
    const { result } = renderHook(() => useMemberNames());
    await waitFor(() => expect(result.current("user_150")).toBe("Member150"));
    expect(result.current("user_3")).toBe("Member3");
    expect(result.current("user_gone")).toBe("user_gone");
  });
});
