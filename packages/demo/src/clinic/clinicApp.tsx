/* Juniper Health's patient portal: the results, the open one with its markers, the booked visits, and the chat docked on the right. */
import type { ReactNode } from "react";
import { cancelAppointment, clearHighlights, flagOf, knownResult, patient, rangeText, results, showResult, useClinic } from "./clinic.js";
import type { Highlight, LabResult, Marker } from "./clinic.js";
import { dayText } from "./clinicCase.js";

const navigation = ["Results", "Visits", "Messages", "Prescriptions"];

function navClass(index: number): string {
  if (index === 0) {
    return "jhNav on";
  }
  return "jhNav";
}

function outOfRange(result: LabResult): number {
  return result.markers.filter((marker) => flagOf(marker) !== "normal").length;
}

/* Where the value and the reference range sit on the bar, in percent. The bar shows half a range of room on each side. */
function scale(marker: Marker): { zoneLeft: number; zoneWidth: number; dot: number } {
  const span = marker.high - marker.low;
  const from = Math.max(0, marker.low - span / 2);
  const width = marker.high + span / 2 - from;
  const dot = Math.min(97, Math.max(3, ((marker.value - from) / width) * 100));
  return { zoneLeft: ((marker.low - from) / width) * 100, zoneWidth: (span / width) * 100, dot };
}

function MarkerRow({ marker, highlight }: { marker: Marker; highlight: Highlight | undefined }) {
  const flag = flagOf(marker);
  const { zoneLeft, zoneWidth, dot } = scale(marker);
  let className = `jhMarker jh-${flag}`;
  if (highlight) {
    className += " jhMarked";
  }
  return (
    <li className={className}>
      <span className="jhMarkerName">{marker.name}</span>
      <span className="jhValue">
        {marker.value} <small>{marker.unit}</small>
      </span>
      <span className="jhBar" aria-hidden="true">
        <span className="jhZone" style={{ left: `${zoneLeft}%`, width: `${zoneWidth}%` }} />
        <span className="jhDot" style={{ left: `${dot}%` }} />
      </span>
      <span className="jhRange">{rangeText(marker)}</span>
      <span className="jhFlag">{flag}</span>
      {highlight && (
        <span className="jhNote">
          <b>Assistant</b> {highlight.note}
        </span>
      )}
    </li>
  );
}

function ResultTab({ result, open }: { result: LabResult; open: boolean }) {
  const flagged = outOfRange(result);
  let className = "jhTab";
  if (open) {
    className += " on";
  }
  let badge = <span className="jhBadge jhBadgeFine">all in range</span>;
  if (flagged > 0) {
    badge = <span className="jhBadge">{flagged} out of range</span>;
  }
  return (
    <button type="button" className={className} aria-pressed={open} onClick={() => showResult(result.id)}>
      <span className="jhTabName">{result.name}</span>
      <span className="jhTabDate">{dayText(result.takenOn)}</span>
      {badge}
    </button>
  );
}

export function ClinicApp({ chat }: { chat: ReactNode }) {
  const clinic = useClinic();
  const result = knownResult(clinic.resultID);
  const highlights = clinic.highlights[result.id] ?? [];
  return (
    <div className="jh">
      <aside className="jhSide">
        <div className="jhBrand">
          <span className="jhSprig" />
          Juniper Health
        </div>
        <nav>
          {navigation.map((item, index) => (
            <span key={item} className={navClass(index)}>
              {item}
            </span>
          ))}
        </nav>
        <p className="jhFoot">
          A made-up clinic and a made-up patient.
          <br />
          <a href="/">← All demos</a>
        </p>
      </aside>
      <main className="jhMain">
        <header className="jhHello">
          <h1>Good to see you, {patient.firstName}.</h1>
          <p>
            {patient.fullName} · born {patient.born}
          </p>
        </header>
        <div className="jhTabs">
          {results.map((entry) => (
            <ResultTab key={entry.id} result={entry} open={entry.id === result.id} />
          ))}
        </div>
        <section className="jhSheet">
          <div className="jhSheetHead">
            <div>
              <h2>{result.name}</h2>
              <p>
                Taken {dayText(result.takenOn)} · ordered by {result.orderedBy}
              </p>
            </div>
            {highlights.length > 0 && (
              <button type="button" className="jhClear" onClick={clearHighlights}>
                Clear the assistant's notes
              </button>
            )}
          </div>
          <ul className="jhMarkers">
            {result.markers.map((marker) => (
              <MarkerRow key={marker.key} marker={marker} highlight={highlights.find((highlight) => highlight.marker === marker.key)} />
            ))}
          </ul>
        </section>
        <section className="jhVisits">
          <h2>Your visits</h2>
          {clinic.appointments.length === 0 && <p className="jhEmpty">Nothing booked yet. Ask the assistant to find a time.</p>}
          {clinic.appointments.map(({ slot, reason }) => (
            <div key={slot.id} className="jhVisit">
              <span className="jhVisitWhen">
                {dayText(slot.day)}
                <b>{slot.time}</b>
              </span>
              <span>
                <b>{slot.doctor}</b> · {slot.specialty}
                <br />
                <small>{reason}</small>
              </span>
              <button type="button" onClick={() => cancelAppointment(slot.id)}>
                Cancel
              </button>
            </div>
          ))}
        </section>
      </main>
      <div className="jhChat">{chat}</div>
    </div>
  );
}
