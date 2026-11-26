/* The pictures of the cases on the main page: each a small drawing of the product, in the product's own colours. */
import type { ReactNode } from "react";

const candles = [
  [44, 30, 0],
  [50, 26, 1],
  [40, 34, 0],
  [48, 22, 0],
  [58, 28, 1],
  [52, 40, 0],
  [70, 30, 0],
  [84, 24, 1],
  [78, 36, 0],
  [96, 28, 0],
  [108, 22, 1],
  [102, 30, 0],
];

function RobotArt() {
  const cell = 40;
  const walls = [
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 0],
    [4, 0],
    [5, 0],
    [6, 0],
    [7, 0],
    [4, 1],
    [4, 3],
    [0, 4],
    [1, 4],
    [2, 4],
    [3, 4],
    [4, 4],
    [5, 4],
    [6, 4],
    [7, 4],
  ];
  return (
    <svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">
      <rect width="320" height="200" fill="#17150f" />
      {[1, 2, 3, 4, 5, 6, 7].map((line) => (
        <line key={`v${line}`} x1={line * cell} x2={line * cell} y1="0" y2="200" stroke="#2b2820" />
      ))}
      {[1, 2, 3, 4].map((line) => (
        <line key={`h${line}`} x1="0" x2="320" y1={line * cell} y2={line * cell} stroke="#2b2820" />
      ))}
      {walls.map(([x, y]) => (
        <rect key={`${x}:${y}`} x={(x ?? 0) * cell} y={(y ?? 0) * cell} width={cell} height={cell} fill="#3a362b" stroke="#2b2820" />
      ))}
      <path className="artPath" d="M60 60 L60 140 L100 140 L140 100 L180 100 L260 100" fill="none" stroke="#ffc16d" strokeWidth="2" strokeDasharray="2 7" strokeLinecap="round" />
      {/* key */}
      <g stroke="#7db8ff" strokeWidth="4" fill="none" strokeLinecap="round">
        <circle cx="92" cy="140" r="7" />
        <path d="M99 140 H116 M110 140 V147" />
      </g>
      {/* door */}
      <rect x="165" y="85" width="30" height="30" rx="3" fill="#7db8ff" />
      <circle cx="180" cy="97" r="3.5" fill="#17150f" />
      <rect x="178.5" y="98" width="3" height="9" fill="#17150f" />
      {/* exit */}
      <rect x="246" y="86" width="28" height="28" rx="3" fill="none" stroke="#ffc16d" strokeWidth="2.5" strokeDasharray="6 4" />
      <path d="M253 100 H267 M262 95 L267 100 L262 105" fill="none" stroke="#ffc16d" strokeWidth="2.5" strokeLinecap="round" />
      {/* robot */}
      <g className="artRobot">
        <line x1="60" y1="43" x2="60" y2="48" stroke="#ffc16d" strokeWidth="2" />
        <circle cx="60" cy="42" r="2.5" fill="#ffc16d" />
        <rect x="46" y="48" width="28" height="22" rx="6" fill="#ffc16d" />
        <rect x="52" y="55" width="5" height="6" rx="1.5" fill="#17150f" />
        <rect x="63" y="55" width="5" height="6" rx="1.5" fill="#17150f" />
        <rect x="50" y="72" width="8" height="4" rx="2" fill="#ffc16d" />
        <rect x="62" y="72" width="8" height="4" rx="2" fill="#ffc16d" />
      </g>
    </svg>
  );
}

function ExchangeArt() {
  return (
    <svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">
      <rect width="320" height="180" fill="#11161b" />
      {[45, 90, 135].map((y) => (
        <line key={y} x1="0" x2="320" y1={y} y2={y} stroke="#1e262e" />
      ))}
      {candles.map(([base, size, down], index) => {
        let color = "#3ddc97";
        if (down) {
          color = "#ff5d6c";
        }
        const x = 22 + index * 17;
        const top = 150 - (base ?? 0) - (size ?? 0) / 2;
        return (
          <g key={index} stroke={color} fill={color}>
            <line x1={x} x2={x} y1={top - 7} y2={top + (size ?? 0) + 7} />
            <rect x={x - 4.5} y={top} width="9" height={size} />
          </g>
        );
      })}
      <line x1="0" x2="320" y1="62" y2="62" stroke="#ffc16d" strokeWidth="1.5" strokeDasharray="7 5" />
      <text x="8" y="55" fill="#ffc16d" fontSize="9" fontFamily="ui-monospace, Menlo, monospace" fontWeight="700">
        RANGE HIGH
      </text>
      <polyline className="artTrace" pathLength={1} points="209,28 236,44 256,34 296,10" transform="translate(0 16)" fill="none" stroke="#ffc16d" strokeWidth="2.5" strokeLinejoin="round" />
      <circle cx="296" cy="26" r="4" fill="#ffc16d" />
    </svg>
  );
}

function TallyfoxArt() {
  const rows: [number, string, string][] = [
    [34, "#fbe1dc", "#c4532f"],
    [64, "#fbe1dc", "#c4532f"],
    [94, "#dfe9fb", "#3f66b3"],
    [124, "#dcefe2", "#2f7d4f"],
    [154, "#eceee8", "#7b8279"],
  ];
  return (
    <svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">
      <rect width="320" height="180" fill="#f4f5f1" />
      <rect width="54" height="180" fill="#15251c" />
      <rect x="12" y="14" width="14" height="14" rx="4" fill="#2f8a5b" />
      {[44, 60, 76, 92].map((y) => (
        <rect key={y} x="12" y={y} width="30" height="5" rx="2.5" fill="#36493e" />
      ))}
      <rect x="66" y="14" width="244" height="160" rx="8" fill="#fff" stroke="#e3e5df" />
      {rows.map(([y, tint, ink]) => (
        <g key={y}>
          <line x1="66" x2="310" y1={y + 14} y2={y + 14} stroke="#edeee9" />
          <rect x="78" y={y - 2} width="34" height="5" rx="2.5" fill="#c9cdc5" />
          <rect x="124" y={y - 2} width="62" height="5" rx="2.5" fill="#1b2a22" />
          <rect x="200" y={y - 6} width="38" height="13" rx="6.5" fill={tint} />
          <rect x="207" y={y - 2} width="24" height="5" rx="2.5" fill={ink} />
        </g>
      ))}
      {/* the assistant's confirmation card */}
      <g className="artCard">
        <rect x="170" y="72" width="136" height="92" rx="12" fill="#fffaf0" stroke="#e9cf9c" />
        <rect x="182" y="84" width="52" height="4" rx="2" fill="#b9741a" />
        <rect x="182" y="96" width="92" height="7" rx="3.5" fill="#1a1a1a" />
        <rect x="182" y="111" width="70" height="4" rx="2" fill="#c9c2b3" />
        <rect x="182" y="121" width="56" height="4" rx="2" fill="#c9c2b3" />
        <rect x="232" y="136" width="62" height="18" rx="9" fill="#ffc16d" />
        <rect x="182" y="136" width="42" height="18" rx="9" fill="none" stroke="#d9d3c7" />
      </g>
    </svg>
  );
}

function ClinicArt() {
  /* y, where the dot sits, out of range */
  const rows: [number, number, boolean][] = [
    [50, 96, true],
    [78, 150, false],
    [106, 205, true],
    [134, 160, false],
  ];
  return (
    <svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">
      <rect width="320" height="180" fill="#eef2f4" />
      <rect width="46" height="180" fill="#18293a" />
      <circle cx="19" cy="22" r="5" fill="#8ea6ff" />
      <circle cx="28" cy="19" r="4" fill="#6f8cf5" />
      {[48, 64, 80].map((y) => (
        <rect key={y} x="10" y={y} width="26" height="5" rx="2.5" fill="#34485c" />
      ))}
      <rect x="60" y="16" width="246" height="150" rx="12" fill="#fff" stroke="#dbe2e7" />
      <rect x="74" y="28" width="92" height="7" rx="3.5" fill="#18293a" />
      {/* the row the assistant marked */}
      <rect x="64" y="94" width="238" height="24" rx="6" fill="#fff0cf" />
      <rect x="64" y="94" width="3" height="24" fill="#ffc16d" />
      {rows.map(([y, dot, flagged]) => {
        let color = "#2e8b6e";
        if (flagged) {
          color = "#d9512f";
        }
        return (
          <g key={y}>
            <rect x="74" y={y - 2.5} width="44" height="5" rx="2.5" fill="#b9c4cd" />
            <rect x="132" y={y - 3} width="100" height="6" rx="3" fill="#e9eef1" />
            <rect x="152" y={y - 3} width="50" height="6" rx="3" fill="#bfe3d5" />
            <circle cx={dot + 40} cy={y} r="5.5" fill={color} stroke="#fff" strokeWidth="2" />
            <rect x="262" y={y - 5} width="30" height="10" rx="5" fill={color} opacity="0.2" />
          </g>
        );
      })}
      {/* the booked visit */}
      <g className="artCard">
        <rect x="196" y="122" width="112" height="46" rx="10" fill="#eef1fb" stroke="#c5cdea" />
        <rect x="206" y="131" width="26" height="28" rx="5" fill="#3d5fc4" />
        <rect x="211" y="138" width="16" height="3" rx="1.5" fill="#fff" />
        <rect x="211" y="146" width="10" height="7" rx="1.5" fill="#fff" />
        <rect x="240" y="135" width="54" height="6" rx="3" fill="#18293a" />
        <rect x="240" y="148" width="38" height="5" rx="2.5" fill="#9aa7d6" />
      </g>
    </svg>
  );
}

function HrArt() {
  /* x, the person's colour, days of leave, the ink on that colour */
  const people: [number, string, string, string][] = [
    [22, "#cbbcf2", "30", "#2b1b33"],
    [166, "#e8552b", "28", "#fff"],
  ];
  return (
    <svg viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice">
      <rect width="320" height="180" fill="#f6ede2" />
      {/* the same question, asked by two people */}
      <rect x="92" y="14" width="136" height="28" rx="14" fill="#2b1b33" />
      <rect x="108" y="25" width="104" height="6" rx="3" fill="#fffaf4" />
      <path className="artPath" d="M130 42 Q104 54 88 70 M190 42 Q216 54 232 70" fill="none" stroke="#2b1b33" strokeWidth="2" strokeDasharray="2 7" strokeLinecap="round" />
      {people.map(([x, tint, days, ink]) => (
        <g key={x} transform={`translate(${x} 72)`}>
          <rect x="3" y="3" width="132" height="92" rx="14" fill="#2b1b33" />
          <rect width="132" height="92" rx="14" fill="#fffaf4" stroke="#2b1b33" strokeWidth="2" />
          <circle cx="24" cy="24" r="12" fill={tint} stroke="#2b1b33" strokeWidth="1.5" />
          <rect x="44" y="15" width="48" height="6" rx="3" fill="#2b1b33" />
          <rect x="44" y="27" width="68" height="5" rx="2.5" fill="#b9a9bd" />
          <text x="14" y="78" fontSize="34" fontWeight="800" fontFamily="system-ui, sans-serif" fill="#e8552b" letterSpacing="-2">
            {days}
          </text>
          <rect x="62" y="56" width="56" height="16" rx="8" fill={tint} stroke="#2b1b33" strokeWidth="1.5" />
          <rect x="70" y="62" width="40" height="4" rx="2" fill={ink} />
        </g>
      ))}
    </svg>
  );
}

export const caseArt: Record<string, ReactNode> = {
  hr: <HrArt />,
  clinic: <ClinicArt />,
  robot: <RobotArt />,
  exchange: <ExchangeArt />,
  tallyfox: <TallyfoxArt />,
};
