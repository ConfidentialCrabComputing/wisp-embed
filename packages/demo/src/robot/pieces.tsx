import type { Thing } from "./world.js";

/* The room's pieces, drawn on a 40 by 40 cell. Colours come from CSS (currentColor and variables). */

export function RobotPiece() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <line x1="20" y1="4" x2="20" y2="10" className="robotAntenna" />
      <circle cx="20" cy="4" r="2.4" className="robotBulb" />
      <rect x="7" y="10" width="26" height="19" rx="6" className="robotHead" />
      <rect x="12" y="16" width="5" height="6" rx="2" className="robotEye" />
      <rect x="23" y="16" width="5" height="6" rx="2" className="robotEye" />
      <rect x="11" y="31" width="7" height="5" rx="2" className="robotFoot" />
      <rect x="22" y="31" width="7" height="5" rx="2" className="robotFoot" />
    </svg>
  );
}

function KeyPiece() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="13" cy="20" r="6" fill="none" stroke="currentColor" strokeWidth="4" />
      <path d="M19 20 H33 M27 20 V26 M32 20 V25" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

function DoorPiece() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <rect x="3" y="3" width="34" height="34" rx="3" className="doorLeaf" />
      <circle cx="20" cy="18" r="3.4" className="doorHole" />
      <rect x="18.4" y="19" width="3.2" height="8" rx="1.2" className="doorHole" />
    </svg>
  );
}

function CratePiece() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <rect x="5" y="5" width="30" height="30" rx="3" className="crateBody" />
      <path d="M5 5 L35 35 M35 5 L5 35" className="crateBrace" />
      <rect x="5" y="5" width="30" height="30" rx="3" className="crateEdge" />
    </svg>
  );
}

function PlatePiece() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="13" className="plateRing" />
      <circle cx="20" cy="20" r="6" className="plateCore" />
    </svg>
  );
}

function GatePiece() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" preserveAspectRatio="none">
      {[6, 15, 24, 33].map((x) => (
        <rect key={x} x={x - 1.6} y="0" width="3.2" height="40" className="gateBar" />
      ))}
      <rect x="0" y="17" width="40" height="3" className="gateBar" />
    </svg>
  );
}

function ExitPiece() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <rect x="6" y="6" width="28" height="28" rx="4" className="exitFrame" />
      <path d="M14 20 H26 M21 14 L27 20 L21 26" className="exitArrow" />
    </svg>
  );
}

const pieces: Record<Thing["kind"], () => React.JSX.Element> = { key: KeyPiece, door: DoorPiece, crate: CratePiece, plate: PlatePiece, gate: GatePiece, exit: ExitPiece };

export function ThingPiece({ kind }: { kind: Thing["kind"] }) {
  const Piece = pieces[kind];
  return <Piece />;
}
