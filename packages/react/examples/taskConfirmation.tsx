import { useCallback, useRef, useState } from "react";
import { ToolDeclined } from "@usewisp/embed-sdk/toolRound";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";

export interface TaskDraft {
  projectID: string;
  title: string;
}

export interface Project {
  projectID: string;
  name: string;
}

export interface TaskCard {
  cardID: number;
  task: TaskDraft;
  project: Project;
  answer: (accepted: boolean) => void;
}

export interface TaskToolProps {
  readProject: (projectID: string, signal: AbortSignal) => Promise<Project>;
  createTask: (task: TaskDraft, signal: AbortSignal) => Promise<{ taskID: string }>;
}

/*
 * Shows a confirmation and resolves with the End User's answer. A signal
 * that is already aborted rejects at once and shows nothing. An abort while
 * the confirmation is shown hides it and rejects with the signal's reason.
 * show() returns the function that hides what it showed; a show() that
 * throws rejects with its error, so it must throw before it shows anything.
 * The hide function must not throw: it runs in the abort listener or in the
 * End User's click, after the promise settles.
 */
export function confirmWithSignal(show: (answer: (accepted: boolean) => void) => () => void, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    let settled = false;
    let hide = () => {};
    const settle = (finish: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      signal.removeEventListener("abort", stop);
      finish();
      hide();
    };
    const stop = () => settle(() => reject(signal.reason));
    signal.addEventListener("abort", stop, { once: true });
    try {
      hide = show((accepted) => settle(() => resolve(accepted)));
    } catch (error) {
      settle(() => reject(error));
      return;
    }
    if (settled) {
      hide();
    }
  });
}

function taskDraftOf(args: Record<string, unknown>): TaskDraft {
  return { projectID: String(args.projectID), title: String(args.title) };
}

export function useTaskCards() {
  const [cards, setCards] = useState<TaskCard[]>([]);
  const nextCardID = useRef(0);
  const confirmTask = useCallback(
    (task: TaskDraft, project: Project, signal: AbortSignal) =>
      confirmWithSignal((answer) => {
        nextCardID.current += 1;
        const card: TaskCard = { cardID: nextCardID.current, task, project, answer };
        setCards((shown) => [...shown, card]);
        return () => setCards((shown) => shown.filter((other) => other.cardID !== card.cardID));
      }, signal),
    [],
  );
  return { cards, confirmTask };
}

export function TaskTools(props: TaskToolProps) {
  const { cards, confirmTask } = useTaskCards();

  useConversationClientTool("createTask", async (args, { signal }) => {
    const task = taskDraftOf(args);
    const project = await props.readProject(task.projectID, signal);
    signal.throwIfAborted();
    const accepted = await confirmTask(task, project, signal);
    signal.throwIfAborted();
    if (!accepted) {
      throw new ToolDeclined();
    }
    return props.createTask(task, signal);
  });

  return (
    <>
      {cards.map((card) => (
        <TaskConfirmation key={card.cardID} card={card} />
      ))}
    </>
  );
}

export function TaskConfirmation({ card }: { card: TaskCard }) {
  return (
    <div role="group" aria-label="Confirm the new task">
      <p>
        Create the task “{card.task.title}” in {card.project.name} ({card.task.projectID})?
      </p>
      <button type="button" onClick={() => card.answer(true)}>
        Create task
      </button>
      <button type="button" onClick={() => card.answer(false)}>
        Cancel
      </button>
    </div>
  );
}
