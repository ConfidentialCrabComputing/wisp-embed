import {
  useClerk,
  useOrganization,
  useOrganizationList,
  useUser,
} from "@clerk/react";
import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { AssistantView, Route } from "./consoleRoutes.js";
import wordmark from "./icons/bc57b.svg";
import homeIcon from "./icons/138a6.svg";
import chevronIcon from "./icons/89028.svg";
import assistantsIcon from "./icons/e4ea7.svg";
import installIcon from "./icons/install.svg";
import apiKeysIcon from "./icons/51fa7.svg";
import usageIcon from "./icons/34dd9.svg";
import membersIcon from "./icons/1bc39.svg";
import profileIcon from "./icons/6bc28.svg";
import darkHomeIcon from "./icons/a230a.svg";
import settingsIcon from "./icons/744cc.svg";
import userIcon from "./icons/19d75.svg";
import organizationIcon from "./icons/773b2.svg";
import signOutIcon from "./icons/3563e.svg";
import sidebarIcon from "./icons/sidebar.svg";
import { InvitationNotices } from "./invitations.js";
import { OrganizationModal } from "./organizationModal.js";
import { useOutsideDismiss } from "./outsideDismiss.js";

type SidebarView = Exclude<Route["view"], AssistantView>;

interface NavItem {
  view: SidebarView;
  label: string;
  icon: string;
}

const navItems: NavItem[] = [
  { view: "assistants", label: "Assistants", icon: assistantsIcon },
  { view: "install", label: "Sites", icon: installIcon },
  { view: "apiKeys", label: "API keys", icon: apiKeysIcon },
  { view: "usage", label: "Usage", icon: usageIcon },
  { view: "members", label: "Members", icon: membersIcon },
  { view: "enrollmentKey", label: "Enrollment key", icon: settingsIcon },
];

const operatorNavItems: NavItem[] = [
  { view: "organizations", label: "Organizations", icon: homeIcon },
  { view: "operatorUsage", label: "Usage", icon: usageIcon },
  { view: "members", label: "Operators", icon: membersIcon },
];

export interface ConsoleSidebarProps {
  route: Route;
  navigate: (route: Route) => void;
  operator?: boolean;
  /** Receives the element under the Assistants item that the workspace fills with its list. */
  assistantSlot?: (element: HTMLElement | null) => void;
  launcher?: ReactNode;
  narrow?: boolean;
  moving?: boolean;
  covered?: boolean;
  onToggleNarrow?: () => void;
}

function sidebarView(route: Route): SidebarView {
  if ("assistantID" in route) {
    return "assistants";
  }
  if (route.view === "houseStyle") {
    return "install";
  }
  return route.view;
}

function currentPage(active: boolean): "page" | undefined {
  if (active) {
    return "page";
  }
  return undefined;
}

export function ConsoleSidebar({
  route,
  navigate,
  operator = false,
  assistantSlot,
  launcher,
  narrow = false,
  moving = false,
  covered = false,
  onToggleNarrow,
}: ConsoleSidebarProps) {
  const { organization, membership } = useOrganization();
  const { userMemberships, setActive } = useOrganizationList({
    userMemberships: { infinite: true },
  });
  const { user } = useUser();
  const clerk = useClerk();
  const [organizationMenu, setOrganizationMenu] = useState(false);
  const [userMenu, setUserMenu] = useState(false);
  const [organizationOpen, setOrganizationOpen] = useState(false);
  const organizationWrap = useRef<HTMLDivElement>(null);
  const userWrap = useRef<HTMLDivElement>(null);
  const closeOrganizationMenu = useCallback(
    () => setOrganizationMenu(false),
    [],
  );
  const closeUserMenu = useCallback(() => setUserMenu(false), []);
  useOutsideDismiss(organizationWrap, organizationMenu, closeOrganizationMenu);
  useOutsideDismiss(userWrap, userMenu, closeUserMenu);
  const active = sidebarView(route);
  let items = navItems;
  if (operator) {
    items = operatorNavItems;
  }
  function toggleOrganizationMenu(): void {
    setUserMenu(false);
    setOrganizationMenu(!organizationMenu);
  }
  function toggleUserMenu(): void {
    setOrganizationMenu(false);
    setUserMenu(!userMenu);
  }
  function closeMenusOnEscape(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === "Escape") {
      setOrganizationMenu(false);
      setUserMenu(false);
    }
  }
  async function switchTo(organizationID: string): Promise<void> {
    setOrganizationMenu(false);
    if (setActive) {
      await setActive({ organization: organizationID });
    }
  }
  let organizationName = "Organization";
  if (organization) {
    organizationName = organization.name;
  }
  let role = "Member";
  if (membership?.roleName) {
    role = membership.roleName;
  }
  let userName = "Account";
  let userEmail = "";
  if (user) {
    userName = user.fullName || user.username || "Account";
    userEmail = user.primaryEmailAddress?.emailAddress || "";
  }
  let toggleLabel = "Narrow the menu";
  if (narrow) {
    toggleLabel = "Widen the menu";
  }
  const otherOrganizations = (userMemberships.data || [])
    .map((entry) => entry.organization)
    .filter((entry) => entry.id !== organization?.id);
  return (
    <aside
      className="console-sidebar"
      data-slide="menu"
      data-narrow={(narrow && !moving) || undefined}
      data-moving={moving || undefined}
      inert={covered}
    >
      <div className="brand-block">
        <img className="brand-wordmark" src={wordmark} alt="Wisp" />
        <span>Console</span>
        <img className="brand-mark" src="/favicon.png" alt="" />
        {onToggleNarrow && (
          <button
            type="button"
            className="icon-button sidebar-toggle"
            aria-label={toggleLabel}
            onClick={onToggleNarrow}
          >
            <img src={sidebarIcon} alt="" />
          </button>
        )}
      </div>
      <div
        ref={organizationWrap}
        className="organization-switcher-wrap"
        onKeyDown={closeMenusOnEscape}
      >
        <button
          className="organization-pill"
          aria-expanded={organizationMenu}
          onClick={toggleOrganizationMenu}
        >
          <span className="organization-avatar">
            <img src={homeIcon} alt="" />
          </span>
          <span className="organization-name" title={organizationName}>
            {organizationName}
          </span>
          <img className="organization-chevron" src={chevronIcon} alt="" />
        </button>
        {organizationMenu && (
          <div
            className="popover organization-popover"
            role="dialog"
            aria-label="Organization switcher"
          >
            <div className="popover-profile">
              <span className="organization-avatar dark">
                <img src={darkHomeIcon} alt="" />
              </span>
              <span>
                <strong>{organizationName}</strong>
                <small>{role}</small>
              </span>
            </div>
            {otherOrganizations.map((entry) => (
              <button
                key={entry.id}
                className="organization-option"
                onClick={() => void switchTo(entry.id)}
              >
                <img src={homeIcon} alt="" />
                <span>{entry.name}</span>
              </button>
            ))}
            <button
              onClick={() => {
                navigate({ view: "members" });
                setOrganizationMenu(false);
              }}
            >
              <img src={settingsIcon} alt="" />
              Manage
            </button>
            <div className="popover-divider" />
            <p>Secured by Clerk</p>
          </div>
        )}
      </div>
      <InvitationNotices />
      <nav className="sidebar-nav" aria-label="Console">
        {items.map((item) => (
          <div key={item.view} className="nav-group">
            <button
              aria-current={currentPage(active === item.view)}
              onClick={() => navigate({ view: item.view })}
            >
              <img src={item.icon} alt="" />
              <span className="nav-label">{item.label}</span>
            </button>
            {item.view === "assistants" && active === "assistants" && (
              <div ref={assistantSlot} className="assistant-slot" />
            )}
          </div>
        ))}
      </nav>
      {launcher}
      <div
        ref={userWrap}
        className="user-menu-wrap"
        onKeyDown={closeMenusOnEscape}
      >
        <button
          className="user-avatar"
          aria-label="User menu"
          aria-expanded={userMenu}
          onClick={toggleUserMenu}
        >
          <img src={profileIcon} alt="" />
        </button>
        {userMenu && (
          <div
            className="popover user-popover"
            role="dialog"
            aria-label="User menu popover"
          >
            <div className="popover-profile">
              <span className="user-avatar accent">
                <img src={userIcon} alt="" />
              </span>
              <span>
                <strong>{userName}</strong>
                <small>{userEmail}</small>
              </span>
            </div>
            <button onClick={() => clerk.openUserProfile()}>
              <img src={settingsIcon} alt="" />
              Manage account
            </button>
            {organization && (
              <button
                onClick={() => {
                  setUserMenu(false);
                  setOrganizationOpen(true);
                }}
              >
                <img src={organizationIcon} alt="" />
                Organization
              </button>
            )}
            <button onClick={() => void clerk.signOut()}>
              <img src={signOutIcon} alt="" />
              Sign out
            </button>
            <div className="popover-divider" />
            <p>Secured by Clerk</p>
          </div>
        )}
      </div>
      {organizationOpen && (
        <OrganizationModal onClose={() => setOrganizationOpen(false)} />
      )}
    </aside>
  );
}
