import type { ClerkProvider, OrganizationProfile } from "@clerk/react";
import type { ComponentProps } from "react";

const flat = { boxShadow: "none !important" };
const font = "satoshi, ui-sans-serif, system-ui, sans-serif";
const controlBorder = "1px solid #d9d3c7 !important";
const popover = { boxShadow: "0 8px 24px rgb(16 15 13 / 0.12)" };
const focusRing = {
  borderColor: "#100f0d !important",
  boxShadow: "0 0 0 3px rgba(255, 193, 109, 0.5) !important",
};

export const clerkAppearance: ComponentProps<
  typeof ClerkProvider
>["appearance"] = {
  variables: {
    colorPrimary: "#1a1a1a",
    colorPrimaryForeground: "#ffffff",
    colorDanger: "#b42318",
    colorForeground: "#1a1a1a",
    colorMutedForeground: "#5c5a57",
    colorMuted: "#fdf9ef",
    colorBackground: "#ffffff",
    colorInput: "#ffffff",
    colorInputForeground: "#1a1a1a",
    colorNeutral: "#1a1a1a",
    colorBorder: "#d9d3c7",
    colorRing: "#1a1a1a",
    fontFamily: font,
    fontFamilyButtons: font,
    borderRadius: "12px",
    fontSize: "1rem",
  },
  elements: {
    cardBox: { ...flat, border: "1px solid #ebe5d8", borderRadius: "16px" },
    card: flat,
    footer: { background: "#fdf9ef" },
    formButtonPrimary: {
      ...flat,
      border: "none",
      background: "#ffc16d",
      color: "#100f0d",
      borderRadius: "999px",
      fontWeight: 600,
      "&:hover, &:focus": { background: "#f5b763" },
      "&:focus-visible": { outline: "2px solid #100f0d", outlineOffset: "2px" },
    },
    formFieldInput: { ...flat, border: controlBorder, "&:focus": focusRing },
    socialButtonsBlockButton: {
      ...flat,
      border: controlBorder,
      borderRadius: "999px",
    },
    organizationSwitcherTrigger: {
      color: "#1a1a1a",
      width: "100%",
      justifyContent: "space-between",
      padding: "8px 10px",
      borderRadius: "12px",
      border: "1px solid #ebe5d8",
      background: "#ffffff",
    },
    organizationSwitcherPopoverCard: popover,
    userButtonPopoverCard: popover,
    avatarBox: { background: "#ffc16d", color: "#100f0d" },
  },
};

export const embeddedProfileAppearance: ComponentProps<
  typeof OrganizationProfile
>["appearance"] = {
  elements: {
    rootBox: { width: "100%" },
    cardBox: {
      ...flat,
      width: "100%",
      maxWidth: "none",
      height: "auto",
      minHeight: "calc(100vh - 18px)",
      "@media (max-width: 900px)": { minHeight: "0" },
      border: "none",
      borderRadius: "16px",
    },
    navbar: { background: "#fdf9ef", borderRight: "1px solid #ebe5d8" },
    scrollBox: flat,
    pageScrollBox: { padding: "24px 32px" },
    page: { maxWidth: "none" },
  },
};
