import type { Presentation } from "@usewisp/embed-protocol/installation";
import { themeIcons } from "@usewisp/embed-protocol/themes";
import wispFace from "../assets/wispFace.svg";
import { Glyph } from "./icons.js";

const iconShare = 0.54;

export function Avatar({ presentation, size, onHeader = false }: { presentation: Presentation; size: number; onHeader?: boolean }) {
  const { avatarImage, theme, accent, headerColor } = presentation;
  const box = { width: size, height: size };
  if (avatarImage) {
    return <img className="avatar" src={avatarImage} alt="" style={box} />;
  }
  if (theme === "light") {
    return (
      <span className="avatar wisp" style={box} aria-hidden="true">
        <img src={wispFace} alt="" />
      </span>
    );
  }
  let look = "avatar mark";
  if (onHeader && accent === headerColor) {
    look = "avatar mark veiled";
  }
  return (
    <span className={look} style={box} aria-hidden="true">
      <Glyph name={themeIcons[theme]} size={size * iconShare} />
    </span>
  );
}
