import assert from "node:assert/strict";
import { draftAfterDictation, roomBytesLeft, withDictated } from "../src/assistant/dictationDraft.js";

const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const limitWarning = "The transcript reached the message limit. Check the text before you send it.";

assert.equal(roomBytesLeft("", 100), 100);
assert.equal(roomBytesLeft("abc", 100), 96, "the separator takes a byte");
assert.equal(roomBytesLeft("abc ", 100), 96);
assert.equal(roomBytesLeft("é👋", 100), 100 - 2 - 4 - 1);
assert.equal(roomBytesLeft("x".repeat(120), 100), 0);

assert.equal(withDictated("Bonjour", "à tous"), "Bonjour à tous");
assert.equal(withDictated("", "à tous"), "à tous");
assert.equal(withDictated("Bonjour", ""), "Bonjour", "an empty partial leaves the draft");

const saved = { text: "Create a link", warning: "The live transcript stopped before the end. Check the text, then dictate the rest again." };
assert.deepEqual(draftAfterDictation(saved, { kind: "text", text: "for 20 euros", confirmed: true }, 16_384), { text: "Create a link for 20 euros", warning: saved.warning });
assert.deepEqual(draftAfterDictation(saved, { kind: "text", text: "", confirmed: true }, 16_384), { text: "Create a link", warning: saved.warning });
assert.deepEqual(draftAfterDictation(saved, { kind: "text", text: "", confirmed: false, reason: "noFinal" }, 16_384), { text: "Create a link", warning: saved.warning, problem: "The live transcript stopped before any text. Dictate again." });
assert.deepEqual(draftAfterDictation({ text: "Hi" }, { kind: "text", text: "there", confirmed: true }, 16_384), { text: "Hi there", warning: undefined });

const near = draftAfterDictation({ text: "abcdefghij" }, { kind: "text", text: "éééé", confirmed: true }, 16);
assert.deepEqual(near, { text: "abcdefghij éé", warning: limitWarning });
assert.ok(bytes(near.text) <= 16);
assert.deepEqual(draftAfterDictation({ text: "abcdefghij" }, { kind: "text", text: "a👋b", confirmed: true }, 16), { text: "abcdefghij a👋", warning: limitWarning });
assert.deepEqual(draftAfterDictation({ text: "x".repeat(16) }, { kind: "text", text: "more", confirmed: true }, 16), { text: "x".repeat(16), warning: limitWarning });

console.log("dictation draft: ok");
