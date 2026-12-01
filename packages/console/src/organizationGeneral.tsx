import organizationIcon from "./icons/e62e3.svg";

export interface OrganizationGeneralProps {
  organizationName: string | undefined;
  leaving: boolean;
  onLeavingChange: (leaving: boolean) => void;
  onLeave: () => void;
}

export function OrganizationGeneral({
  organizationName,
  leaving,
  onLeavingChange,
  onLeave,
}: OrganizationGeneralProps) {
  return (
    <section className="organization-detail general-screen">
      <h1>General</h1>
      <div className="settings-row">
        <span>Profile</span>
        <div className="organization-profile">
          <span className="organization-profile-avatar">
            <img src={organizationIcon} alt="" />
          </span>
          <strong>{organizationName}</strong>
        </div>
      </div>
      <div className="settings-row">
        <span>Leave organization</span>
        {!leaving && (
          <button className="danger-button" onClick={() => onLeavingChange(true)}>
            Leave organization
          </button>
        )}
        {leaving && (
          <div className="leave-confirm">
            <span>
              Leave {organizationName}? You lose access to this Console.
            </span>
            <button
              className="secondary-button"
              onClick={() => onLeavingChange(false)}
            >
              Cancel
            </button>
            <button className="danger-solid" onClick={onLeave}>
              Confirm leave
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
