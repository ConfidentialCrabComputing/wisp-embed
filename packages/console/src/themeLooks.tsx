import type { Presentation } from "@usewisp/embed-protocol/installation";
import { textColorOn } from "@usewisp/embed-protocol/accentColor";
import { themeIcons, themeNames, themeStyles } from "@usewisp/embed-protocol/themes";
import type { IconName, ThemeName } from "@usewisp/embed-protocol/themes";
import camera from "@wisp-embed/widget/assets/camera.svg";
import chat from "@wisp-embed/widget/assets/chat.svg";
import coverBlush from "@wisp-embed/widget/assets/coverBlush.jpg";
import coverCarbon from "@wisp-embed/widget/assets/coverCarbon.jpg";
import coverLight from "@wisp-embed/widget/assets/coverLight.jpg";
import coverMidnight from "@wisp-embed/widget/assets/coverMidnight.jpg";
import coverOlive from "@wisp-embed/widget/assets/coverOlive.jpg";
import heart from "@wisp-embed/widget/assets/heart.svg";
import scissors from "@wisp-embed/widget/assets/scissors.svg";
import sparkle from "@wisp-embed/widget/assets/sparkle.svg";
import wispFace from "@wisp-embed/widget/assets/wispFace.svg";

const icons: Record<IconName, string> = { camera, chat, heart, scissors, sparkle };
const covers: Record<ThemeName, string> = { light: coverLight, midnight: coverMidnight, blush: coverBlush, olive: coverOlive, carbon: coverCarbon };
const labels: Record<ThemeName, string> = { light: "Light", midnight: "Midnight", blush: "Blush", olive: "Olive", carbon: "Carbon" };
const tileCorners = { rounded: 4, rounder: 4, soft: 3.3, sharp: 1.7 };

export function ThemeTiles({ value, onChange }: { value: ThemeName; onChange: (theme: ThemeName) => void }) {
  return (
    <div className="theme-tiles" role="radiogroup" aria-label="Theme">
      {themeNames.map((name) => {
        const style = themeStyles[name];
        const radius = tileCorners[style.corners];
        return (
          <button key={name} type="button" role="radio" aria-checked={value === name} onClick={() => onChange(name)}>
            <span className="theme-outline">
              <span className="theme-tile" style={{ background: style.background }} aria-hidden="true">
                <i style={{ background: style.accent }} />
                <b style={{ background: textColorOn(style.background) }} />
                <s style={{ background: style.assistantMessage, borderRadius: radius }} />
                <u style={{ background: style.visitorMessage, borderRadius: radius }} />
              </span>
            </span>
            {labels[name]}
          </button>
        );
      })}
    </div>
  );
}

function Mark({ look, size }: { look: Presentation; size: number }) {
  return (
    <span className="look-round" style={{ background: look.accent, color: textColorOn(look.accent) }} aria-hidden="true">
      <span className="look-glyph" style={{ maskImage: `url("${icons[themeIcons[look.theme]]}")`, width: size, height: size }} />
    </span>
  );
}

export function AvatarSample({ look }: { look: Presentation }) {
  if (look.avatarImage) {
    return <img className="look-round" src={look.avatarImage} alt="" />;
  }
  if (look.theme === "light") {
    return (
      <span className="look-round look-wisp" aria-hidden="true">
        <img src={wispFace} alt="" />
      </span>
    );
  }
  return <Mark look={look} size={21.6} />;
}

export function LauncherSample({ look }: { look: Presentation }) {
  if (look.launcherImage) {
    return <img className="look-round" src={look.launcherImage} alt="" />;
  }
  return <Mark look={look} size={19} />;
}

export function CoverSample({ look }: { look: Presentation }) {
  if (look.headerImage === "none") {
    return <span className="look-cover" style={{ background: look.headerColor }} aria-hidden="true" />;
  }
  let source = look.headerImage;
  if (source === "theme") {
    source = covers[look.theme];
  }
  return <img className="look-cover" src={source} alt="" />;
}
