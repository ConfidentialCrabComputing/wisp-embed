import { CopyID } from "./copyID.js";
import profileIcon from "./icons/b0c6a.svg";

export function MemberUserCell({
  name,
  identifier,
  userID,
  currentUser,
}: {
  name: string;
  identifier?: string;
  userID?: string;
  currentUser: boolean;
}) {
  return (
    <div className="member-user">
      <span className="member-avatar">
        <img src={profileIcon} alt="" />
      </span>
      <span>
        <span className="member-name-row">
          <strong>{name}</strong>
          {currentUser && <span className="you-tag">You</span>}
        </span>
        <small>{identifier}</small>
        {userID && <CopyID value={userID} />}
      </span>
    </div>
  );
}
