/*
 * Self-check of the robot's room, without a model: every level can be solved
 * with the page's functions, the alternative ways work, and a blocked way
 * fails with a reason.   tsx scripts/robotWorldCheck.ts
 */
import assert from "node:assert/strict";
import { drop, levels, look, moveTo, parseLevel, pickUp, push, use } from "../src/robot/world.js";

const step = () => Promise.resolve();
const level = (index: number) => parseLevel(levels[index]?.rows ?? []);

// Level 1: the door stops the robot until the key opens it.
let world = level(0);
await assert.rejects(moveTo(world, "exit", step), /closed off by: blue door at \(4,3\)/);
await moveTo(world, "blue key", step);
pickUp(world, "blue key");
await moveTo(world, "blue door", step);
use(world, "blue door");
assert.equal((await moveTo(world, "exit", step)).levelComplete, true);

// Level 3, with push: one cell leaves the crate in the way, a second one clears the corridor.
world = level(2);
await push(world, "crate", "east", 1, step);
await assert.rejects(moveTo(world, "exit", step), /closed off by: crate at \(5,3\)/);
await push(world, "crate", "east", 1, step);
assert.equal((await moveTo(world, "exit", step)).levelComplete, true);

// Level 3, without push: the red key and the red door.
world = level(2);
await moveTo(world, "red key", step);
pickUp(world, "red key");
assert.throws(() => use(world, "red door"), /not next to you/);
await moveTo(world, "red door", step);
use(world, "red door");
assert.equal((await moveTo(world, "exit", step)).levelComplete, true);

// Level 4: standing on the plate opens the gate, and leaving the plate closes it.
world = level(3);
await moveTo(world, "plate", step);
assert.equal(look(world).things.find((thing) => thing.name === "gate")?.state, "open");
await assert.rejects(moveTo(world, "exit", step), /gate closed in front of you/);

// Level 4, with push: the crate holds the plate down.
world = level(3);
await push(world, "crate", "east", 1, step);
await push(world, "crate", "south", 1, step);
assert.equal((await moveTo(world, "exit", step)).levelComplete, true);

// Level 4, without push: a dropped key holds the plate down.
world = level(3);
await moveTo(world, "blue key", step);
pickUp(world, "blue key");
await moveTo(world, "plate", step);
drop(world);
assert.equal((await moveTo(world, "exit", step)).levelComplete, true);

// A crate does not go through a wall, and an unknown name lists the real ones.
world = level(2);
await assert.rejects(push(world, "crate", "north", 1, step), /not free/);
await assert.rejects(moveTo(world, "treasure", step), /The things here: crate, red key, red door, exit/);

// Boxed in: pushing one crate two cells opens the ring.
world = level(1);
await assert.rejects(moveTo(world, "exit", step), /closed off by: crate 2/);
await push(world, "crate 5", "east", 2, step);
assert.equal((await moveTo(world, "exit", step)).levelComplete, true);

// Two locks: the red door hides the blue key.
world = level(4);
await moveTo(world, "red key", step);
pickUp(world, "red key");
await moveTo(world, "red door", step);
use(world, "red door");
await moveTo(world, "blue key", step);
pickUp(world, "blue key");
await moveTo(world, "blue door", step);
use(world, "blue door");
assert.equal((await moveTo(world, "exit", step)).levelComplete, true);

// Everything at once: the key is needed behind the gate, so only the crate can hold the plate.
world = level(5);
await push(world, "crate", "east", 1, step);
await push(world, "crate", "south", 2, step);
await moveTo(world, "blue key", step);
pickUp(world, "blue key");
await moveTo(world, "blue door", step);
use(world, "blue door");
assert.equal((await moveTo(world, "exit", step)).levelComplete, true);

console.log("robot world: ok");
