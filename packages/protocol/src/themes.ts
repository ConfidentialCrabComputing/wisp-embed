export const themeNames = ["light", "midnight", "blush", "olive", "carbon"] as const;
export const fontNames = ["notoSans", "dmSans", "manrope", "lora", "ibmPlexSans"] as const;
export const cornerNames = ["rounded", "rounder", "soft", "sharp"] as const;
export const iconNames = ["chat", "sparkle", "scissors", "heart", "camera"] as const;

export const formatNames = ["bubble", "teaser", "bar", "side", "block", "search"] as const;
export const blockPlaces = ["after", "before", "inside"] as const;

export type FormatName = (typeof formatNames)[number];
export type BlockPlace = (typeof blockPlaces)[number];
export type ThemeName = (typeof themeNames)[number];
export type FontName = (typeof fontNames)[number];
export type CornerName = (typeof cornerNames)[number];
export type IconName = (typeof iconNames)[number];

export interface ThemeStyle {
  font: FontName;
  corners: CornerName;
  accent: string;
  headerColor: string;
  background: string;
  assistantMessage: string;
  visitorMessage: string;
}

export const themeStyles: Record<ThemeName, ThemeStyle> = {
  light: { font: "notoSans", corners: "rounded", accent: "#ffc16d", headerColor: "#ffffff", background: "#ffffff", assistantMessage: "#f3f3f1", visitorMessage: "#ffe5be" },
  midnight: { font: "dmSans", corners: "rounder", accent: "#bcacff", headerColor: "#282538", background: "#191822", assistantMessage: "#2b2938", visitorMessage: "#bcacff" },
  blush: { font: "manrope", corners: "rounder", accent: "#a42d38", headerColor: "#ffcbc6", background: "#fff8f6", assistantMessage: "#f9e4e1", visitorMessage: "#a42d38" },
  olive: { font: "lora", corners: "soft", accent: "#42553f", headerColor: "#42553f", background: "#fffcf5", assistantMessage: "#f1efe5", visitorMessage: "#e0e7d9" },
  carbon: { font: "ibmPlexSans", corners: "sharp", accent: "#d2f859", headerColor: "#191c1d", background: "#191c1d", assistantMessage: "#2a2e30", visitorMessage: "#d2f859" },
};

export const themeIcons: Record<ThemeName, IconName> = { light: "chat", midnight: "sparkle", blush: "scissors", olive: "heart", carbon: "camera" };
