/* Self-check of Fernhill People's rules, without a model: tsx scripts/hrCheck.ts */
import assert from "node:assert/strict";
import { balanceOf, currentPerson, dayFromNow, draftRequest, fileRequest, getPortal, inProbation, people, promptVariablesOf, requestsOf, resetPortal, showPolicy, signInAs, tenureText, withdrawRequest, workingDays } from "../src/hr/hr.js";
import { caseAssistants } from "./caseAssistants.js";
import { hrPrompt, hrPromptVariables } from "../src/hr/hrTools.js";

resetPortal();
const [lena, tomas] = people;
assert.ok(lena && tomas);

// Days and time in the company
assert.equal(workingDays("2026-11-27", "2026-12-04"), 6, "Friday to the next Friday");
assert.equal(workingDays("2026-11-28", "2026-11-29"), 0, "a weekend");
assert.equal(tenureText({ ...lena, startedOn: "2026-07-28" }, "2026-11-27"), "3 months");
assert.equal(tenureText({ ...lena, startedOn: "2020-07-27" }, "2026-11-27"), "6 years and 4 months");
assert.equal(inProbation(lena), true);
assert.equal(inProbation(tomas), false);

// The prompt variables: what the prompt names, the backend gives, for each person
const variables = promptVariablesOf(lena);
assert.deepEqual(Object.keys(variables).sort(), [...hrPromptVariables].sort());
assert.deepEqual([...hrPrompt.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).filter((name) => !hrPromptVariables.includes(name ?? "")), []);
assert.match(variables.probation ?? "", /^in probation until \d{4}-\d{2}-\d{2}$/);
assert.equal(promptVariablesOf(tomas).team, "manages a team of 6");
const endUsers = caseAssistants.find((found) => found.key === "hr")?.people?.();
assert.equal(endUsers?.tomas?.endUserID, "fernhill-demo-tomas");
assert.notEqual(endUsers?.lena?.endUserID, endUsers?.tomas?.endUserID);

// The balance
assert.equal(currentPerson().key, "lena");
const before = balanceOf(lena);
assert.deepEqual([before.allowance, before.planned, before.remaining], [30, 0, 30 - before.taken]);
assert.equal(balanceOf(tomas).planned, requestsOf(tomas)[1]?.days);

// A request
assert.throws(() => draftRequest("next Monday", "2027-01-01"), /YYYY-MM-DD/);
assert.throws(() => draftRequest(dayFromNow(0), dayFromNow(3)), /after today/);
assert.throws(() => draftRequest(dayFromNow(9), dayFromNow(8)), /before the first day/);
assert.throws(() => draftRequest(dayFromNow(10), dayFromNow(100)), /working days, and Lena has/);
const filed = fileRequest(dayFromNow(10), dayFromNow(16), " Family trip ") as { workingDays: number; remaining: number; requestStatus: string };
assert.equal(filed.workingDays, 5, "any seven days in a row hold five working days");
assert.equal(filed.remaining, before.remaining - 5);
assert.equal(filed.requestStatus, "waiting for the manager");
assert.throws(() => draftRequest(dayFromNow(16), dayFromNow(18)), /overlaps/);

// Another person has leave of their own
signInAs("tomas");
assert.equal(requestsOf(currentPerson()).length, 2);
signInAs("lena");
const request = requestsOf(lena).at(-1);
assert.ok(request);
withdrawRequest(request.id);
assert.equal(balanceOf(lena).remaining, before.remaining);

// The handbook
showPolicy("expenses");
assert.equal(getPortal().policy, "expenses");
assert.throws(() => showPolicy("dress-code"), /no page "dress-code".*time-off/);

console.log("fernhill people: ok");
