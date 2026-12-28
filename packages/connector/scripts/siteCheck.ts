import { z } from "zod";
import { logEntrySchema, proposalSchema } from "../src/contract.js";
import type { Proposal } from "../src/contract.js";
import { check, finish } from "./checks.js";
import { apply, php, propose, shop, signIn, staff } from "./localWordPress.js";
import type { Person } from "./localWordPress.js";

/*
 * The checks of a WordPress without a shop, started with WISP_SITE=practice.
 * The booking extension on it was written by others and declares its own
 * actions, so they check what the engine makes of actions it does not know.
 */
await php('update_option("wispConnection", ["secret" => "none", "connectedAt" => "2026-12-24 10:00:00", "version" => Wisp\\Embed\\VERSION, "installationID" => wp_generate_uuid4(), "staffAssistantID" => wp_generate_uuid4(), "keyID" => wp_generate_uuid4()]); delete_option("wispActions");');
const [owner, editor, clerk] = await Promise.all([signIn("owner"), signIn("manager"), signIn("clerk")]);

const read = async (person: Person, tool: string, args: object) => staff(person, "POST", `tools/${tool}`, { arguments: args });
const use = async (action: string, input: object = {}) => JSON.stringify((await read(owner, "useAction", { action, input })).body);
const ask = (person: Person, action: string, input: object) => staff(person, "POST", "proposals", { tool: "proposeAction", arguments: { action, input } });
const card = (action: string, input: object) => propose(owner, "proposeAction", { action, input });
const lines = (proposal: Proposal) => Object.fromEntries(proposal.about.map((line) => [line.label, line.value]));
const appointment = async (id: number) => php(`wp_set_current_user(1); echo json_decode(wp_json_encode(wp_get_ability("amelia/get-appointment")->execute(["appointmentId" => ${id}])), true)["appointment"]["bookingStart"];`);
const undo = async (proposal: Proposal) => staff(owner, "POST", `log/${proposal.entryID ?? ""}/undo`, {});

const found = z.object({ actions: z.array(z.object({ action: z.string(), level: z.string(), input: z.unknown().optional() })) });
const search = async (words: string) => found.parse((await read(owner, "readActions", { search: words })).body).actions;
const booking = await search("cancel appointment");
check("a search gives the actions of an extension, with how to call the best ones", booking.some((entry) => entry.action === "amelia/cancel-booking" && entry.level === "needsApproval" && entry.input !== undefined), booking.map((entry) => entry.action).join(" "));
const every = await search("");
check("what deletes or touches settings and payments starts turned off", every.every((entry) => !/delete|payment|settings/.test(entry.action)) && (await ask(owner, "amelia/update-payment-settings", {})).status === 422);

const people = await use("amelia/list-customers");
const agenda = await use("amelia/list-appointments");
check("the model reads the agenda and never who comes", agenda.includes("Follow-up visit") && agenda.includes("[hidden]") && !/Hugo|Okafor|mail\.example|39 98/.test(people + agenda), agenda.slice(0, 200));

const before = await appointment(2);
const move = await card("amelia/reschedule-appointment", { appointmentId: 2, bookingStart: "2027-02-01 16:00" });
check("the card says who and what, one line for each, and the title and the note say nobody", lines(move).Customer === "Mina Okafor" && lines(move).Employee === "Ines Prat" && lines(move).Service === "Follow-up visit" && move.fields[0]?.before === before && !/Mina|Okafor/.test(move.title + move.note), JSON.stringify(move.about));
const moved = proposalSchema.parse((await apply(owner, move, { bookingStart: "2027-02-01 15:00" })).body);
check("the person's own value is the one that is written, once", moved.state === "applied" && (await appointment(2)) === "2027-02-01 15:00:00" && proposalSchema.parse((await apply(owner, move)).body).entryID === moved.entryID, moved.summary);
const taken = logEntrySchema.parse((await undo(moved)).body);
check("undoing puts the former time back", taken.undone && (await appointment(2)) === before, await appointment(2));

const late = await card("amelia/reschedule-appointment", { appointmentId: 1, bookingStart: "2027-02-02 16:00" });
await php('wp_set_current_user(1); wp_get_ability("amelia/reschedule-appointment")->execute(["appointmentId" => 1, "bookingStart" => "2027-02-03 10:00"]);');
check("a card is out of date when somebody changed the thing meanwhile", proposalSchema.parse((await apply(owner, late)).body).state === "stale" && (await appointment(1)) === "2027-02-03 10:00:00");

const visit = await card("amelia/create-appointment", { serviceId: 2, providerId: 1, customerId: 3, bookingStart: "2027-02-04 11:00" });
check("the IDs of a new thing are shown as names, and the card says that it cannot be taken back", lines(visit).Customer === "Mina Okafor" && lines(visit).Service === "Follow-up visit" && visit.note.includes("cannot take this back"), JSON.stringify(visit.about));
const booked = proposalSchema.parse((await apply(owner, visit)).body);
check("and no undo is offered for it", booked.state === "applied" && booked.undoable === false);

const refusals = await Promise.all([ask(owner, "amelia/update-customer", { customerId: 3, email: "[hidden]" }), ask(owner, "amelia/reschedule-appointment", { appointmentId: 2 }), ask(owner, "amelia/reschedule-appointment", { appointmentId: 2, bookingStart: "2027-02-01 16:00", color: "red" }), ask(owner, "amelia/list-customers", {}), ask(owner, "amelia/no-such-action", {})]);
check("a hidden value, a missing one, an unknown one, a read and an invented action are refused", refusals.every((answer) => answer.status === 422), refusals.map((answer) => answer.status));
check("a person without the rights of the extension gets nothing from it", (await ask(editor, "amelia/reschedule-appointment", { appointmentId: 2, bookingStart: "2027-02-01 16:00" })).status === 403 && !(await read(editor, "useAction", { action: "amelia/list-customers", input: {} })).status.toString().startsWith("2"));
check("a person without any right here gets nothing at all", (await Promise.all([read(clerk, "readActions", { search: "" }), ask(clerk, "wisp-embed/page-create", { title: "No", text: "No" }), staff(clerk, "GET", "attention")])).every((answer) => answer.status === 403));

const priceID = Number(await php('echo get_page_by_path("treatments-and-prices")->ID;'));
const text = async () => php(`echo get_post(${priceID})->post_content;`);
const layout = await text();
const price = await card("wisp-embed/page-replace-text", { id: priceID, words: "First visit, 45 minutes: €60.", new_words: "First visit, 45 minutes: €65." });
const priced = proposalSchema.parse((await apply(owner, price)).body);
check("words change on a page and its layout stays", (await text()) === layout.replace("€60", "€65"), priced.summary);
await undo(priced);
check("and come back", (await text()) === layout);
check("words that are not there once are refused", (await staff(owner, "POST", `proposals/${(await card("wisp-embed/page-replace-text", { id: priceID, words: "minutes", new_words: "min" })).proposalID}/apply`, { values: {} })).status === 422);

const draft = proposalSchema.parse((await apply(editor, await propose(editor, "proposeAction", { action: "wisp-embed/page-create", input: { title: "Holidays", text: "We are closed.\n\nSee you soon." } }))).body);
const state = () => php('$page = get_posts(["title" => "Holidays", "post_type" => "page", "post_status" => "any,trash", "numberposts" => 1]); echo $page[0]->post_status ?? "none";');
check("a new page is a draft, and undoing throws it away", (await state()) === "draft" && (await undo(draft)).status === 200 && (await state()) === "trash");

const attention = JSON.stringify((await staff(owner, "GET", "attention")).body);
check("the comments that wait are what needs attention", attention.includes("Comments to read: 2"), attention);
const comments = await use("wisp-embed/comments-query", { status: "hold" });
const spamID = Number(/"id":(\d+)[^}]*casino/.exec(comments)?.[1]);
check("the model reads a comment without its author", comments.includes("casino") && !/WinBig|Hugo/.test(comments), comments.slice(0, 160));
const spam = await card("wisp-embed/comment-update-status", { id: spamID, status: "spam" });
await apply(owner, spam);
check("the person sees the author, and the comment is filed", lines(spam).Author === "WinBig" && (await php(`echo wp_get_comment_status(${spamID});`)) === "spam");

const noteID = Number(await php('echo wp_insert_comment(["comment_post_ID" => get_page_by_path("find-us")->ID, "comment_content" => "Private: Mina paid late", "comment_type" => "order_note", "comment_approved" => 1]);'));
check("a private note that another extension keeps among the comments stays private", !(await use("wisp-embed/comment-get", { id: noteID })).includes("Mina") && !(await use("wisp-embed/comments-query", { status: "approve" })).includes("Mina"));

const page = async (person: Person) => (await fetch(`${shop}/wp-admin/admin.php?page=wisp-embed`, { headers: { cookie: person.headers.cookie ?? "" } })).text();
const settings = await page(owner);
const nonce = /value="wispActions"><input[^>]*name="_wpnonce" value="([^"]+)"/.exec(settings)?.[1] ?? /name="action" value="wispActions">.*?name="_wpnonce" value="([^"]+)"/s.exec(settings)?.[1] ?? "";
const on = [...settings.matchAll(/name="on\[\]" value="([^"]+)" checked/g)].map((match) => match[1] ?? "");
const choose = (names: string[]) => fetch(`${shop}/wp-admin/admin-post.php`, { method: "POST", redirect: "manual", headers: { cookie: owner.headers.cookie ?? "" }, body: new URLSearchParams([["action", "wispActions"], ["_wpnonce", nonce], ...names.map((name) => ["on[]", name])]) });
await choose(on.filter((name) => name !== "amelia/reschedule-appointment"));
check("the owner turns an action off, and it stops at once", on.length > 40 && (await ask(owner, "amelia/reschedule-appointment", { appointmentId: 2, bookingStart: "2027-02-01 16:00" })).status === 422 && !(await search("reschedule appointment")).some((entry) => entry.action === "amelia/reschedule-appointment"), on.length);
await choose(on);
check("only the owner sees that choice", !(await page(editor)).includes("wispActions"));

const home = await (await fetch(`${shop}/`)).text();
check("the site has the script and no tool of a shop", home.includes("/embed/v1/") && !home.includes("readStock"));
const content = await (await fetch(`${shop}/wp-json/wisp/v1/content`)).text();
check("the reference files are the public pages, without the drafts", content.includes("find-us") && content.includes("three-stretches") && !content.includes("summer-hours"));
await php('delete_option("wispConnection");');
check("once disconnected, nothing answers", (await read(owner, "readActions", { search: "" })).status === 410);
finish();
