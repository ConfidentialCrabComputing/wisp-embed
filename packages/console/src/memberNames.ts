import { useOrganization } from "@clerk/react";
import { useEffect } from "react";

export function useMemberNames(): (userID: string) => string {
  const { memberships } = useOrganization({
    memberships: { pageSize: 100, infinite: true },
  });
  const hasNextPage = memberships?.hasNextPage;
  const fetching = memberships?.isFetching;
  useEffect(() => {
    if (hasNextPage && !fetching) {
      void memberships?.fetchNext();
    }
  }, [hasNextPage, fetching]);
  const names = new Map<string, string>();
  for (const entry of memberships?.data || []) {
    const data = entry.publicUserData;
    if (!data?.userId) {
      continue;
    }
    const name = `${data.firstName || ""} ${data.lastName || ""}`.trim();
    names.set(data.userId, name || data.identifier || data.userId);
  }
  return (userID) => names.get(userID) ?? userID;
}
