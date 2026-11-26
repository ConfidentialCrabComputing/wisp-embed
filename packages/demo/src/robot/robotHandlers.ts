import { drop, look, moveTo, pickUp, push, use } from "./world.js";
import type { Step, World } from "./world.js";

type Give = (name: string, run: (args: Record<string, unknown>) => unknown) => void;

// Everything this page does for the brain: six ordinary functions over the
// room. No model, no prompt, no key. `give` is the SDK's client.registerTool.
export function giveRobotFunctions(give: Give, room: () => World, step: Step): void {
  give("look", () => look(room()));
  give("moveTo", ({ target }) => moveTo(room(), target, step));
  give("pickUp", ({ item }) => pickUp(room(), item));
  give("drop", () => drop(room()));
  give("use", ({ target }) => use(room(), target));
  give("push", ({ target, direction, cells }) => push(room(), target, direction, cells, step));
}
