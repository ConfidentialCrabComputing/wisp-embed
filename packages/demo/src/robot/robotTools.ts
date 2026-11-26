/*
 * The robot's functions as the Assistant knows them (Client Tools), and the
 * Assistant's prompt. This and world.ts are all the "AI code" of the game:
 * the page has no model, no key and no prompt logic of its own.
 */

const thingName = { type: "string", maxLength: 40, description: 'The name of a thing exactly as look returns it, such as "blue key" or "crate".' };

export const robotToolDefinitions = [
  {
    name: "look",
    description: "Looks around the room. Returns your position, what you carry, every thing with its name, kind, position and state, and a map of the room.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    timeoutSeconds: 10,
  },
  {
    name: "moveTo",
    description: 'Walks along a free path to a thing or a cell. For a thing that blocks the way (a closed door or gate, a crate) you stop next to it; otherwise you stop on it. Fails with the reason when there is no free path.',
    parameters: {
      type: "object",
      properties: { target: { type: "string", maxLength: 40, description: 'A thing\'s name, such as "exit", or a cell as "x,y".' } },
      required: ["target"],
      additionalProperties: false,
    },
    timeoutSeconds: 30,
  },
  {
    name: "pickUp",
    description: "Picks up a key that lies on your cell or next to you. You carry one thing at a time.",
    parameters: { type: "object", properties: { item: thingName }, required: ["item"], additionalProperties: false },
    timeoutSeconds: 10,
  },
  {
    name: "drop",
    description: "Puts the thing you carry on the cell you stand on.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    timeoutSeconds: 10,
  },
  {
    name: "use",
    description: "Uses the key you carry on a door next to you. A door opens only with the key of its colour.",
    parameters: { type: "object", properties: { target: thingName }, required: ["target"], additionalProperties: false },
    timeoutSeconds: 10,
  },
  {
    name: "push",
    description: "Pushes a crate in a straight line. You walk to the cell behind the crate by yourself, then push. The crate stops at a wall or another thing.",
    parameters: {
      type: "object",
      properties: {
        target: thingName,
        direction: { type: "string", enum: ["north", "south", "east", "west"], description: "The way the crate moves. North is up on the map (y decreases), east is right (x increases)." },
        cells: { type: "integer", minimum: 1, maximum: 8, description: "How many cells to push it." },
      },
      required: ["target", "direction", "cells"],
      additionalProperties: false,
    },
    timeoutSeconds: 30,
  },
];

export const robotToolNames = robotToolDefinitions.map((tool) => tool.name);

export const robotAssistantName = "Robot brain (demo)";

export const robotPrompt = `You are the brain of a small robot in a room made of square cells. You cannot see or touch the room yourself. The page the robot lives in gives you functions, and calling them is the only way to act.

## How to work
- Each message gives you a goal and the room as it is now. Reach the goal by calling functions. Do not ask questions.
- Act, read the result, then decide the next call. A result tells you where you are, what you carry and whether the level is complete.
- When a function fails, its message says why. Use that to choose another way. A message that a function is switched off means the page's developer did not give it to you: never call it again, and find a way that uses only the other functions.
- When no way is left, stop and say which function you are missing.
- Stop calling functions as soon as a result has levelComplete true.

## The room
- Walls, closed doors, closed gates and crates block the way. Keys, plates, the exit, open doors and open gates do not.
- A door opens with the key of its colour.
- A gate is open only while a plate has weight on it: you, a crate or a dropped key. It closes again when the weight leaves.
- Plan pushes with the coordinates: to push a crate east you need the cell west of it free, and so on.

## When you finish
Say in one or two short sentences what you did, in the language of the goal. No lists.`;
