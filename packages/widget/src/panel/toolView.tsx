import type { ToolView, ToolViewButton, ToolViewItem } from "../shared/toolView.js";

export interface ToolViewProps {
  view: ToolView;
  /** Buttons that answer for the End User show only while their question is the last one. */
  isLast: boolean;
  pressing: ToolViewButton | undefined;
  onPress: (button: ToolViewButton, onItem: boolean) => void;
}

function Buttons({ buttons, onItem, isLast, pressing, onPress }: Omit<ToolViewProps, "view"> & { buttons: ToolViewButton[]; onItem: boolean }) {
  const shown = buttons.filter((button) => isLast || button.say === undefined);
  if (shown.length === 0) {
    return null;
  }
  return (
    <div className="viewButtons">
      {shown.map((button, index) => (
        <button key={index} type="button" disabled={pressing !== undefined} aria-busy={pressing === button || undefined} onClick={() => onPress(button, onItem)}>
          {button.label}
        </button>
      ))}
    </div>
  );
}

function Item({ item, ...pressed }: Omit<ToolViewProps, "view"> & { item: ToolViewItem }) {
  return (
    <li>
      {item.image && <img src={item.image} alt="" width={64} height={64} />}
      <div>
        <h4>{item.title}</h4>
        {item.detail && <p>{item.detail}</p>}
        {item.price && (
          <p className="viewPrice">
            {item.price} {item.formerPrice && <del>{item.formerPrice}</del>}
          </p>
        )}
        <Buttons buttons={item.buttons} onItem {...pressed} />
      </div>
    </li>
  );
}

export function ToolViewCard({ view, ...pressed }: ToolViewProps) {
  const isChoice = !view.title && view.items.length === 0;
  if (isChoice && !pressed.isLast && view.buttons.every((button) => button.say !== undefined)) {
    return null;
  }
  return (
    <section className="view" data-choice={isChoice || undefined} aria-label={view.title}>
      {view.title && <h3>{view.title}</h3>}
      {view.items.length > 0 && (
        <ul>
          {view.items.map((item, index) => (
            <Item key={index} item={item} {...pressed} />
          ))}
        </ul>
      )}
      {view.note && <p className="viewNote">{view.note}</p>}
      <Buttons buttons={view.buttons} onItem={false} {...pressed} />
    </section>
  );
}
