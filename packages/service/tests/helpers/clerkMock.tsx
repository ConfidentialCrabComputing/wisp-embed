import type { ReactNode } from "react";

export interface ClerkState {
  organizationID: string;
  userID?: string;
  getToken: (options: { template: string; organizationId?: string }) => Promise<string | null>;
}

export function signedInClerk(clerk: ClerkState) {
  return {
    Show: ({ when, children }: { when: string; children: ReactNode }) => (when === "signed-in" && <>{children}</>) || null,
    SignIn: () => null,
    OrganizationSwitcher: () => null,
    OrganizationProfile: () => null,
    UserButton: () => null,
    useAuth: () => ({ isLoaded: true, getToken: clerk.getToken, userId: clerk.userID ?? "user_member" }),
    useOrganization: () => ({ organization: { id: clerk.organizationID }, memberships: { data: [], hasNextPage: false }, invitations: { data: [] } }),
    useOrganizationList: () => ({ userMemberships: { data: [] }, userInvitations: { data: [] } }),
    useUser: () => ({ user: undefined }),
    useClerk: () => ({ openUserProfile: () => undefined, signOut: async () => undefined }),
  };
}
