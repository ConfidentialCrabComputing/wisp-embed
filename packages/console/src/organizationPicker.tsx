import { useClerk, useOrganization, useOrganizationList } from "@clerk/react";
import { Select } from "./select.js";

export function OrganizationPicker() {
  const { organization } = useOrganization();
  const { userMemberships, setActive } = useOrganizationList({
    userMemberships: { infinite: true },
  });
  const options = (userMemberships.data || []).map((entry) => ({
    value: entry.organization.id,
    label: entry.organization.name,
  }));
  if (
    organization &&
    !options.some((option) => option.value === organization.id)
  ) {
    options.unshift({ value: organization.id, label: organization.name });
  }
  if (!organization) {
    return null;
  }
  if (options.length < 2) {
    return <>{organization.name}</>;
  }
  return (
    <Select
      label="Clerk Organization"
      value={organization.id}
      options={options}
      inline={true}
      onChange={(organizationID) =>
        void setActive?.({ organization: organizationID })
      }
    />
  );
}

export function SignOutButton() {
  const clerk = useClerk();
  return (
    <button
      className="text-button setup-sign-out"
      onClick={() => void clerk.signOut()}
    >
      Sign out
    </button>
  );
}
