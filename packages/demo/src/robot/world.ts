/*
 * The robot's room and its rules. Nothing here knows about a model: these are
 * the page's own functions, the only things the brain can do in the room.
 * Every action either changes the room and returns a short report, or throws
 * an Error whose message tells the brain why it could not.
 */

export interface Cell {
  x: number;
  y: number;
}

export type ThingKind = "key" | "door" | "crate" | "plate" | "gate" | "exit";

export interface Thing {
  name: string;
  kind: ThingKind;
  x: number;
  y: number;
  color?: string;
  open?: boolean;
  carried?: boolean;
}

export interface World {
  width: number;
  height: number;
  walls: boolean[][];
  robot: Cell;
  things: Thing[];
  complete: boolean;
}

export type Step = () => Promise<void>;

export const directions = { north: { x: 0, y: -1 }, south: { x: 0, y: 1 }, east: { x: 1, y: 0 }, west: { x: -1, y: 0 } } as const;

export type Direction = keyof typeof directions;

const legend: Record<string, Omit<Thing, "name" | "x" | "y"> | undefined> = {
  E: { kind: "exit" },
  k: { kind: "key", color: "blue" },
  D: { kind: "door", color: "blue", open: false },
  r: { kind: "key", color: "red" },
  X: { kind: "door", color: "red", open: false },
  c: { kind: "crate" },
  p: { kind: "plate" },
  G: { kind: "gate", open: false },
};

function baseName(thing: Omit<Thing, "name" | "x" | "y">): string {
  if (thing.color) {
    return `${thing.color} ${thing.kind}`;
  }
  return thing.kind;
}

/* Rows of one character per cell: # wall, . floor, R robot, and the legend above. */
export function parseLevel(rows: readonly string[]): World {
  const world: World = { width: rows[0]?.length ?? 0, height: rows.length, walls: [], robot: { x: 0, y: 0 }, things: [], complete: false };
  rows.forEach((row, y) => {
    world.walls.push([...row].map((character) => character === "#"));
    [...row].forEach((character, x) => {
      if (character === "R") {
        world.robot = { x, y };
      }
      const thing = legend[character];
      if (thing) {
        world.things.push({ ...thing, name: baseName(thing), x, y });
      }
    });
  });
  // Two things of one kind and colour get numbers, so every name is unique.
  for (const thing of world.things) {
    const twins = world.things.filter((other) => other.name === thing.name);
    if (twins.length > 1) {
      twins.forEach((twin, index) => {
        twin.name = `${twin.name} ${index + 1}`;
      });
    }
  }
  settle(world);
  return world;
}

function blocks(thing: Thing): boolean {
  return !thing.carried && (thing.kind === "crate" || ((thing.kind === "door" || thing.kind === "gate") && !thing.open));
}

function at(world: World, cell: Cell): Thing[] {
  return world.things.filter((thing) => !thing.carried && thing.x === cell.x && thing.y === cell.y);
}

function isWall(world: World, cell: Cell): boolean {
  return world.walls[cell.y]?.[cell.x] ?? true;
}

export function isFree(world: World, cell: Cell): boolean {
  return !isWall(world, cell) && !at(world, cell).some(blocks);
}

function same(a: Cell, b: Cell): boolean {
  return a.x === b.x && a.y === b.y;
}

function distance(a: Cell, b: Cell): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function neighbours(cell: Cell): Cell[] {
  return Object.values(directions).map((d) => ({ x: cell.x + d.x, y: cell.y + d.y }));
}

function where(cell: Cell): string {
  return `(${cell.x},${cell.y})`;
}

/* A plate is pressed by the robot, a crate or a dropped key; every gate is open while any plate is pressed. */
function settle(world: World): void {
  const pressed = world.things.some((plate) => plate.kind === "plate" && (same(plate, world.robot) || at(world, plate).some((thing) => thing.kind === "crate" || thing.kind === "key")));
  for (const gate of world.things) {
    if (gate.kind === "gate") {
      gate.open = pressed || same(gate, world.robot);
    }
  }
  world.complete = world.things.some((thing) => thing.kind === "exit" && same(thing, world.robot));
}

function carried(world: World): Thing | undefined {
  return world.things.find((thing) => thing.carried);
}

function find(world: World, name: unknown): Thing {
  const wanted = String(name).trim().toLowerCase();
  const thing = world.things.find((candidate) => candidate.name === wanted);
  if (!thing) {
    throw new Error(`There is no "${wanted}" in the room. The things here: ${world.things.map((candidate) => candidate.name).join(", ")}.`);
  }
  return thing;
}

/* Breadth-first search over free cells. Returns the cells to walk, without the start, or undefined. */
function pathTo(world: World, goals: Cell[]): Cell[] | undefined {
  const key = (cell: Cell) => cell.y * world.width + cell.x;
  const cameFrom = new Map<number, Cell | undefined>([[key(world.robot), undefined]]);
  const queue = [world.robot];
  for (let head = 0; head < queue.length; head += 1) {
    const cell = queue[head] as Cell;
    if (goals.some((goal) => same(goal, cell))) {
      const path: Cell[] = [];
      for (let back: Cell | undefined = cell; back && !same(back, world.robot); back = cameFrom.get(key(back))) {
        path.unshift(back);
      }
      return path;
    }
    for (const next of neighbours(cell)) {
      if (!cameFrom.has(key(next)) && isFree(world, next)) {
        cameFrom.set(key(next), cell);
        queue.push(next);
      }
    }
  }
  return undefined;
}

/* What closes off the area the robot can reach: the hint the brain needs after "no path". */
function obstacles(world: World): string {
  const seen = new Set<string>([where(world.robot)]);
  const queue = [world.robot];
  const found = new Set<Thing>();
  for (let head = 0; head < queue.length; head += 1) {
    for (const next of neighbours(queue[head] as Cell)) {
      for (const thing of at(world, next).filter(blocks)) {
        found.add(thing);
      }
      if (!seen.has(where(next)) && isFree(world, next)) {
        seen.add(where(next));
        queue.push(next);
      }
    }
  }
  if (found.size === 0) {
    return "Walls close it off.";
  }
  return `The area you can reach is closed off by: ${[...found].map((thing) => `${thing.name} at ${where(thing)}`).join(", ")}.`;
}

async function walk(world: World, path: Cell[], step: Step): Promise<void> {
  for (const cell of path) {
    const blocker = at(world, cell).find(blocks);
    if (blocker) {
      throw new Error(`Stopped at ${where(world.robot)}: the ${blocker.name} closed in front of you.`);
    }
    world.robot = cell;
    settle(world);
    await step();
  }
}

function report(world: World, result: string) {
  let carrying: string | null = null;
  const held = carried(world);
  if (held) {
    carrying = held.name;
  }
  return { result, robot: world.robot, carrying, levelComplete: world.complete };
}

export async function moveTo(world: World, target: unknown, step: Step) {
  const coordinates = /^\s*\(?\s*(\d+)\s*,\s*(\d+)\s*\)?\s*$/.exec(String(target));
  let goals: Cell[];
  let name: string;
  if (coordinates) {
    const cell = { x: Number(coordinates[1]), y: Number(coordinates[2]) };
    if (!isFree(world, cell)) {
      throw new Error(`The cell ${where(cell)} is not free.`);
    }
    goals = [cell];
    name = where(cell);
  } else {
    const thing = find(world, target);
    if (thing.carried) {
      throw new Error(`You are carrying the ${thing.name}.`);
    }
    name = `the ${thing.name}`;
    goals = [thing];
    if (blocks(thing)) {
      goals = neighbours(thing).filter((cell) => isFree(world, cell));
    }
  }
  const path = pathTo(world, goals);
  if (!path) {
    throw new Error(`No free path to ${name}. ${obstacles(world)}`);
  }
  await walk(world, path, step);
  return report(world, `Moved ${path.length} cells, now at ${where(world.robot)}, next to or on ${name}.`);
}

export function pickUp(world: World, item: unknown) {
  const thing = find(world, item);
  if (thing.kind !== "key") {
    throw new Error(`The ${thing.name} cannot be carried. Only keys can.`);
  }
  const held = carried(world);
  if (held) {
    throw new Error(`You already carry the ${held.name}. Drop it first.`);
  }
  if (distance(thing, world.robot) > 1) {
    throw new Error(`The ${thing.name} is at ${where(thing)}, too far from ${where(world.robot)}. Move to it first.`);
  }
  thing.carried = true;
  settle(world);
  return report(world, `Picked up the ${thing.name}.`);
}

export function drop(world: World) {
  const held = carried(world);
  if (!held) {
    throw new Error("You carry nothing.");
  }
  if (at(world, world.robot).some((thing) => thing.kind === "key")) {
    throw new Error("Another key already lies on this cell.");
  }
  held.carried = false;
  held.x = world.robot.x;
  held.y = world.robot.y;
  settle(world);
  return report(world, `Dropped the ${held.name} at ${where(world.robot)}.`);
}

export function use(world: World, target: unknown) {
  const thing = find(world, target);
  if (thing.kind !== "door") {
    throw new Error(`Nothing can be used on the ${thing.name}. Keys open doors of their colour; a gate is open only while a plate has weight on it.`);
  }
  if (thing.open) {
    return report(world, `The ${thing.name} is already open.`);
  }
  if (distance(thing, world.robot) !== 1) {
    throw new Error(`The ${thing.name} is at ${where(thing)}, not next to you. Move to it first.`);
  }
  const held = carried(world);
  if (held?.color !== thing.color) {
    throw new Error(`The ${thing.name} needs the ${thing.color} key in your hands.`);
  }
  thing.open = true;
  world.things = world.things.filter((other) => other !== held);
  settle(world);
  return report(world, `Opened the ${thing.name}. The key stays in the lock.`);
}

export async function push(world: World, target: unknown, direction: unknown, cells: unknown, step: Step) {
  const thing = find(world, target);
  if (thing.kind !== "crate") {
    throw new Error(`The ${thing.name} cannot be pushed. Only crates can.`);
  }
  const d = directions[String(direction) as Direction] as Cell | undefined;
  if (!d) {
    throw new Error(`The direction must be one of: ${Object.keys(directions).join(", ")}.`);
  }
  const wanted = Math.min(Math.max(Math.trunc(Number(cells)) || 1, 1), 8);
  let moved = 0;
  for (; moved < wanted; moved += 1) {
    const behind = { x: thing.x - d.x, y: thing.y - d.y };
    const ahead = { x: thing.x + d.x, y: thing.y + d.y };
    if (!isFree(world, ahead) || same(ahead, world.robot)) {
      if (moved > 0) {
        break;
      }
      throw new Error(`The ${thing.name} cannot move ${String(direction)}: the cell ${where(ahead)} is not free.`);
    }
    if (!same(behind, world.robot)) {
      let path: Cell[] | undefined;
      if (isFree(world, behind)) {
        path = pathTo(world, [behind]);
      }
      if (!path) {
        throw new Error(`To push the ${thing.name} ${String(direction)} you must stand at ${where(behind)}, and you cannot get there.`);
      }
      await walk(world, path, step);
    }
    world.robot = { x: thing.x, y: thing.y };
    thing.x = ahead.x;
    thing.y = ahead.y;
    settle(world);
    await step();
  }
  return report(world, `Pushed the ${thing.name} ${moved} cells ${String(direction)}, it is now at ${where(thing)}.`);
}

function state(thing: Thing): string | undefined {
  if (thing.kind === "door" || thing.kind === "gate") {
    if (thing.open) {
      return "open";
    }
    return "closed";
  }
  if (thing.carried) {
    return "carried by you";
  }
  return undefined;
}

function mapCharacter(world: World, cell: Cell): string {
  if (same(cell, world.robot)) {
    return "R";
  }
  if (isWall(world, cell)) {
    return "#";
  }
  const things = at(world, cell);
  const top = things.find(blocks) ?? things[0];
  if (!top) {
    return ".";
  }
  if (top.kind === "exit") {
    return "E";
  }
  if (blocks(top)) {
    return top.kind.charAt(0).toUpperCase();
  }
  return top.kind.charAt(0);
}

/* Everything the brain may know about the room, as the look function returns it. */
export function look(world: World) {
  const rows = world.walls.map((row, y) => row.map((_, x) => mapCharacter(world, { x, y })).join(""));
  return {
    ...report(world, "You look around."),
    size: { width: world.width, height: world.height },
    coordinates: "(0,0) is the top-left cell; x grows to the east (right), y grows to the south (down).",
    things: world.things.map((thing) => ({ name: thing.name, kind: thing.kind, x: thing.x, y: thing.y, state: state(thing) })),
    map: rows,
    mapLegend: "# wall, . floor, R you, E exit; an upper-case letter blocks the way (D closed door, G closed gate, C crate), a lower-case one does not (k key, p plate, d open door, g open gate).",
  };
}

export function toggleWall(world: World, cell: Cell): void {
  const inside = cell.x > 0 && cell.y > 0 && cell.x < world.width - 1 && cell.y < world.height - 1;
  if (inside && !same(cell, world.robot) && at(world, cell).length === 0) {
    (world.walls[cell.y] as boolean[])[cell.x] = !isWall(world, cell);
  }
}

export const levels = [
  {
    title: "Key and door",
    goal: "Leave the room through the exit.",
    rows: ["#########", "#R..#...#", "#...#...#", "#.k.D..E#", "#...#...#", "#...#...#", "#########"],
  },
  {
    title: "Boxed in",
    goal: "Get out of the crates and reach the exit.",
    rows: ["###########", "#.........#", "#..ccc....#", "#..cRc...E#", "#..ccc....#", "#.........#", "###########"],
  },
  {
    title: "Two ways through",
    goal: "Get to the exit.",
    rows: ["###########", "#R..#.....#", "#...#.....#", "#...c.....#", "#...#.....#", "#r..X....E#", "###########"],
  },
  {
    title: "Plate and gate",
    goal: "Get to the exit. The gate is open only while something heavy lies on the plate.",
    rows: ["###########", "#R......#.#", "#.......#.#", "#.......G.#", "#....c..#.#", "#.k...p.#E#", "###########"],
  },
  {
    title: "Two locks",
    goal: "Get to the exit. You carry one key at a time.",
    rows: ["###########", "#R..#...#.#", "#...#...#.#", "#.r.X.k.D.#", "#...#...#.#", "#...#...#E#", "###########"],
  },
  {
    title: "Everything at once",
    goal: "Get to the exit. The gate needs weight on the plate, and the door behind it needs the key.",
    rows: ["#############", "#R.....#..#.#", "#......#..#.#", "#...c..G..D.#", "#......#..#.#", "#.k..p.#..#E#", "#############"],
  },
] as const;
