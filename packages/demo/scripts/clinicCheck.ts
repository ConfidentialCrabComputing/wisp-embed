/* Self-check of Juniper Health's rules, without a model: tsx scripts/clinicCheck.ts */
import assert from "node:assert/strict";
import { bookAppointment, bookableSlot, cancelAppointment, flagOf, freeSlots, getClinic, highlightMarkers, knownResult, rangeText, records, resetClinic, resultContext, showResult, slots } from "../src/clinic/clinic.js";

resetClinic();
const marker = { key: "x", name: "X", value: 5, unit: "u", low: 0, high: 4 };
assert.equal(flagOf(marker), "high");
assert.equal(flagOf({ ...marker, value: 4 }), "normal");
assert.equal(flagOf({ ...marker, low: 6 }), "low");
assert.equal(rangeText(marker), "below 4");
assert.throws(() => knownResult("x-ray"), /no result "x-ray".*blood-count, lipids/);

// The record
const read = records() as { onScreen: string; results: { outOfRange: number }[]; result: { markers: { key: string; flag: string }[] } };
assert.equal(read.onScreen, "blood-count");
assert.deepEqual(read.results.map((result) => result.outOfRange), [3, 2, 1]);
assert.equal(read.result.markers.find((entry) => entry.key === "ferritin")?.flag, "low");
assert.equal((records("lipids") as typeof read).onScreen, "blood-count", "reading another result does not change the screen");
assert.match(resultContext(knownResult("lipids")), /LDL cholesterol \(key "ldl"\): 152 mg\/dL, reference below 130, high/);

// The screen
showResult("metabolic");
assert.equal(getClinic().resultID, "metabolic");
highlightMarkers("lipids", [{ marker: "ldl", note: "Above the range" }]);
assert.equal(getClinic().resultID, "lipids", "marking opens the result");
assert.throws(() => highlightMarkers("lipids", []), /between 1 and 5/);
assert.throws(() => highlightMarkers("lipids", [{ marker: "ferritin", note: "" }]), /no marker "ferritin".*ldl/);

// Visits
const all = (freeSlots() as { slots: unknown[] }).slots.length;
assert.equal(all, 12);
assert.equal((freeSlots("Cardiology") as { slots: unknown[] }).slots.length, 3);
assert.throws(() => freeSlots("Surgery"), /no "Surgery".*Cardiology/);
const slot = slots[4];
assert.ok(slot);
assert.throws(() => bookableSlot("nope"), /no slot "nope"/);
assert.throws(() => bookAppointment(slot.id, " "), /needs a reason/);
bookAppointment(slot.id, "Vitamin D follow-up");
bookAppointment(slots[0]?.id, "Low ferritin");
assert.deepEqual(getClinic().appointments.map((appointment) => appointment.slot.id), [slots[0]?.id, slot.id], "visits are in order of time");
assert.throws(() => bookableSlot(slot.id), /already booked/);
assert.equal((freeSlots() as { slots: unknown[] }).slots.length, all - 2);
cancelAppointment(slot.id);
assert.equal(bookableSlot(slot.id).id, slot.id, "a cancelled slot is free again");

console.log("juniper clinic: ok");
