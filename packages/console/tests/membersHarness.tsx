import { fireEvent, render, screen, within } from "@testing-library/react";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import {
  memberDecisionMessage,
  memberDecisionRequestSchema,
} from "@usewisp/embed-protocol/onboarding";
import { vi } from "vitest";
import type { SignedConnection } from "../src/signedRequests.js";
import { cliKeyFile, fillSigner } from "./keyFileHarness.js";
import { sentBodies, verifies, wispOrganizationID } from "./signedFakes.js";
import type { InnerFetch } from "./signedFakes.js";

function member(userID: string, firstName: string, lastName: string) {
  return {
    id: userID,
    role: "org:member",
    createdAt: new Date("2026-11-01T00:00:00.000Z"),
    publicUserData: {
      userId: userID,
      firstName,
      lastName,
      identifier: `${(firstName || userID.slice(5)).toLowerCase()}@acme.test`,
    },
    update: clerk.update,
    destroy: clerk.destroy,
  };
}

export const clerk = {
  update: vi.fn(async () => undefined),
  destroy: vi.fn(async (): Promise<unknown> => undefined),
  leave: vi.fn(async (_organizationID: string): Promise<unknown> => undefined),
  setActive: vi.fn(async (_choice: { organization: null }) => undefined),
  inviteMembers: vi.fn(async () => undefined),
  revoke: vi.fn(async () => undefined),
  fetchNext: vi.fn(),
  revalidateMembers: vi.fn(async () => undefined),
  revalidateInvitations: vi.fn(async () => undefined),
  members: [] as unknown[],
  permissions: ["org:sys_memberships:read", "org:sys_memberships:manage"],
};

clerk.members = [
  member("user_Ada", "Ada", "L"),
  member("user_Bob", "Bob", ""),
  {
    ...member("user_Cy", "", ""),
    publicUserData: { userId: "user_Cy", identifier: "cy@acme.test" },
  },
  { ...member("user_Dee", "", ""), publicUserData: undefined },
];

export const clerkModule = {
  useOrganization: (query?: { invitations?: unknown }) => ({
    organization: {
      id: "org_A",
      name: "Acme",
      membersCount: 2,
      inviteMembers: clerk.inviteMembers,
    },
    membership: { permissions: clerk.permissions },
    memberships: {
      data: clerk.members,
      hasNextPage: true,
      fetchNext: clerk.fetchNext,
      revalidate: clerk.revalidateMembers,
    },
    invitations: query?.invitations !== undefined && {
      data: [
        {
          id: "i1",
          emailAddress: "fay@acme.test",
          role: "org:admin",
          createdAt: new Date("2026-11-03T00:00:00.000Z"),
          revoke: clerk.revoke,
        },
        {
          id: "i2",
          emailAddress: "gus@acme.test",
          role: "org:member",
          createdAt: new Date("2026-11-04T00:00:00.000Z"),
          revoke: clerk.revoke,
        },
      ],
      revalidate: clerk.revalidateInvitations,
    },
  }),
  useUser: () => ({ user: { id: "user_Ada", leaveOrganization: clerk.leave } }),
  useOrganizationList: () => ({ setActive: clerk.setActive }),
};

export async function openMembers(connection: SignedConnection | undefined) {
  const { MembersScreen } = await import("../src/membersScreen.js");
  render(<MembersScreen connection={connection} />);
}

export function openMenu(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `Actions for ${name}` }));
  return within(screen.getByRole("menu", { name: `Actions for ${name}` }));
}

export async function signFromMenu(name: string, item: string, title: string) {
  fireEvent.click(openMenu(name).getByRole("menuitem", { name: item }));
  const dialog = within(screen.getByRole("dialog", { name: title }));
  const key = cliKeyFile();
  await fillSigner(dialog, "Enrollment key file", key.file, wispOrganizationID);
  return { dialog, key };
}

export function signedDecision(
  inner: InnerFetch,
  index: number,
  publicKey: string,
) {
  const sent = memberDecisionRequestSchema.options[0].parse(
    sentBodies(inner)[index],
  );
  const valid = verifies(
    memberDecisionMessage(
      wispOrganizationID,
      fromB64u(sent.requestID) ?? new Uint8Array(0),
      sent.timestamp,
      sent,
    ),
    publicKey,
    sent.signature,
  );
  return { sent, valid };
}
