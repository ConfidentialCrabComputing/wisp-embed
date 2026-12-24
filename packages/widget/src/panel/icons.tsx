import back from "../assets/down.svg";
import camera from "../assets/camera.svg";
import chat from "../assets/chat.svg";
import close from "../assets/close.svg";
import heart from "../assets/heart.svg";
import scissors from "../assets/scissors.svg";
import send from "../assets/send.svg";
import sparkle from "../assets/sparkle.svg";
import wordmark from "../assets/wordmark.svg";

const files = { back, down: back, camera, chat, close, heart, scissors, send, sparkle };

const paths = {
  history: "M4 12a8 8 0 1 0 2.6-5.9M4 4v4h4M12 8v4l3 2",
  plus: "M12 5v14M5 12h14",
  stop: "M8 8h8v8H8z",
  page: "M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5",
  phone: "M6 3h3.5l1.6 4.6-2.3 1.7a12 12 0 0 0 5.9 5.9l1.7-2.3L21 14.5V18a3 3 0 0 1-3 3A15 15 0 0 1 3 6a3 3 0 0 1 3-3Z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  bin: "M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13",
};

export function Glyph({ name, size = 18 }: { name: keyof typeof files; size?: number }) {
  return <span className={`glyph ${name}`} style={{ maskImage: `url("${files[name]}")`, width: size, height: size }} aria-hidden="true" />;
}

export function Wordmark() {
  return <span className="glyph wordmark" style={{ maskImage: `url("${wordmark}")` }} role="img" aria-label="Wisp" />;
}

export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}
