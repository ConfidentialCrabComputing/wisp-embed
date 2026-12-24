import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { logEntrySchema, proposalSchema } from "../src/contract.js";
import type { Proposal } from "../src/contract.js";
import { checkChanges } from "./changesCheck.js";

const port = process.env.WISP_SHOP_PORT;
if (!port || port === "8480") {
  throw new Error("These checks change the whole shop. Start a second one, and give its port as WISP_SHOP_PORT.");
}
const shop = `http://localhost:${port}`;
const api = `${shop}/wp-json/wisp/v1`;
const compose = fileURLToPath(new URL("../wordpress/compose.yaml", import.meta.url));
let failures = 0;

function check(name: string, passed: boolean, detail: unknown = ""): void {
  let mark = "ok  ";
  if (!passed) {
    mark = "FAIL";
    failures += 1;
  }
  process.stdout.write(`${mark} ${name} ${String(detail)}\n`);
}

async function php(code: string): Promise<string> {
  const { stdout } = await promisify(execFile)("docker", ["compose", "-f", compose, "run", "--rm", "-T", "cli", "php", "-d", "memory_limit=512M", "/usr/local/bin/wp", "eval", code]);
  return stdout.trim();
}

interface Person {
  headers: Record<string, string>;
}

async function signIn(name: string): Promise<Person> {
  const first = await fetch(`${shop}/wp-login.php`);
  const jar = new Map<string, string>();
  const keep = (answer: Response) => answer.headers.getSetCookie().forEach((line) => jar.set(line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).split(";")[0] ?? ""));
  const cookie = () => [...jar].map(([key, value]) => `${key}=${value}`).join("; ");
  keep(first);
  keep(await fetch(`${shop}/wp-login.php`, { method: "POST", redirect: "manual", headers: { cookie: cookie() }, body: new URLSearchParams({ log: name, pwd: name, testcookie: "1" }) }));
  const nonce = await (await fetch(`${shop}/wp-admin/admin-ajax.php?action=rest-nonce`, { headers: { cookie: cookie() } })).text();
  return { headers: { cookie: cookie(), "x-wp-nonce": nonce, "content-type": "application/json" } };
}

async function staff(person: Person, method: "GET" | "POST", path: string, body?: object) {
  const answer = await fetch(`${api}/${path}`, { method, headers: person.headers, body: body && JSON.stringify(body) });
  return { status: answer.status, body: (await answer.json()) as unknown };
}

async function visitor(path: string, body: object, origin = shop) {
  const answer = await fetch(`${api}/public/${path}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: answer.status, body: (await answer.json()) as { error?: string; done?: string; products?: { productID: string; availability: string }[] } };
}

const propose = async (person: Person, tool: string, args: object): Promise<Proposal> => proposalSchema.parse((await staff(person, "POST", "proposals", { tool, arguments: args })).body);
const apply = (person: Person, proposal: Proposal, values: object = {}) => staff(person, "POST", `proposals/${proposal.proposalID}/apply`, { values: { outcome: proposal.outcomes.at(-1)?.key, ...values } });

const connection = `["secret" => "none", "connectedAt" => "2026-12-23 10:00:00", "installationID" => wp_generate_uuid4(), "staffAssistantID" => wp_generate_uuid4(), "keyID" => wp_generate_uuid4()]`;
await php(`update_option("wispConnection", ${connection});`);
const [manager, clerk] = await Promise.all([signIn("manager"), signIn("clerk")]);
const stockOf = async (productID: string) => {
  const read = z.object({ products: z.array(z.object({ productID: z.string(), stock: z.number().nullable(), price: z.string(), peopleWaiting: z.number() })) }).parse((await staff(manager, "POST", "tools/readProducts", { arguments: {} })).body);
  return read.products.find((product) => product.productID === productID);
};
const productID = await php('echo get_page_by_path("norr-50-mm-f-1-2", OBJECT, "product")->ID;');
await php(`wc_update_product_stock(${productID}, 0); global $wpdb; $wpdb->query("DELETE FROM {$wpdb->prefix}wispRequests"); $wpdb->query("DELETE FROM {$wpdb->prefix}wispMessages"); delete_option("wispExampleMail"); $wpdb->query("DELETE FROM {$wpdb->prefix}wispRates");`);

const soldOut = await php('$product = wc_get_product(get_page_by_path("secret-lens", OBJECT, "product")->ID ?? 0); if (!$product) { $product = new WC_Product_Simple(); $product->set_name("Secret lens"); $product->set_status("draft"); $product->set_regular_price("10"); $product->save(); } $out = wc_get_product(get_page_by_path("sold-out-cap", OBJECT, "product")->ID ?? 0); if (!$out) { $out = new WC_Product_Simple(); $out->set_name("Sold out cap"); $out->set_regular_price("5"); $out->set_manage_stock(true); $out->set_stock_quantity(0); $out->save(); } wp_update_post(["ID" => $product->get_id(), "post_name" => "secret-lens", "post_author" => 1]); if (!username_exists("helper")) { add_role("wispHelper", "Helper", ["read" => true, "edit_products" => true]); wp_insert_user(["user_login" => "helper", "user_pass" => "helper", "user_email" => "helper@shop.example", "role" => "wispHelper"]); } echo $out->get_id();');
const pageFor = async (person?: Person) => (await fetch(`${shop}/`, { headers: { cookie: person?.headers.cookie ?? "" } })).text();
const scriptAddress = "/embed/v1/";
const decide = async (person: Person, action: string, from = person) => {
  const nonceIn = (page: string) => new RegExp(`value="${action}">.*?name="_wpnonce" value="([^"]+)"`, "s").exec(page)?.[1] ?? "";
  const nonce = nonceIn(await (await fetch(`${shop}/wp-admin/admin.php?page=wisp-embed`, { headers: { cookie: from.headers.cookie ?? "" } })).text());
  return (await fetch(`${shop}/wp-admin/admin-post.php`, { method: "POST", redirect: "manual", headers: { cookie: person.headers.cookie ?? "" }, body: new URLSearchParams({ action, _wpnonce: nonce }) })).status;
};
const owner = await signIn("owner");
check("a shop connected by an older version keeps showing its Assistant", (await pageFor()).includes(scriptAddress));
await php('Wisp\\Embed\\Connection::show(false);');
const [stranger, buyer, team] = [await pageFor(), await pageFor(clerk), await pageFor(manager)];
check("before the owner decides, only the people who manage the shop get the script and the choice", !stranger.includes(scriptAddress) && !buyer.includes(scriptAddress) && !buyer.includes("wispPreview") && team.includes(scriptAddress) && team.includes("wispPreview"));
const refusedChoice = [await decide(clerk, "wispShow", owner), await decide(owner, "wispShow", clerk)];
check("another role or a request without its nonce decides nothing", refusedChoice.every((status) => status === 403) && !(await pageFor()).includes(scriptAddress), refusedChoice);
const isShown = async () => (await fetch(`${api}/shown`)).text();
const hiddenAnswer = await isShown();
const showed = await decide(owner, "wispShow");
const shownAnswer = await isShown();
const seenByAll = (await pageFor()).includes(scriptAddress) && !(await pageFor(manager)).includes("wispPreview");
const hid = await decide(owner, "wispHide");
check("the owner shows it to visitors and hides it again, and the shop says so to the Console", hiddenAnswer === '{"shown":false,"previewed":true}' && shownAnswer === '{"shown":true,"previewed":false}' && showed === 302 && seenByAll && hid === 302 && !(await pageFor()).includes(scriptAddress));
const finished = await php('$user = get_user_by("login", "owner")->ID; $id = fn () => wp_generate_uuid4(); $before = get_option("wispConnection"); $run = function (bool $shown) use ($user, $id): bool { Wisp\\Embed\\Connection::show($shown); parse_str(parse_url(Wisp\\Embed\\Connection::begin($user), PHP_URL_QUERY), $query); $request = json_decode(base64_decode(strtr($query["request"], "-_", "+/")), true); Wisp\\Embed\\Connection::finish($user, ["state" => $request["state"], "installationID" => $id(), "staffAssistantID" => $id(), "keyID" => $id(), "publicAssistantID" => $id()]); return $request["shown"] === $shown && Wisp\\Embed\\Connection::isShown() === $shown; }; $kept = $run(true) && $run(false); Wisp\\Embed\\Connection::forget(); parse_str(parse_url(Wisp\\Embed\\Connection::begin($user), PHP_URL_QUERY), $query); $request = json_decode(base64_decode(strtr($query["request"], "-_", "+/")), true); Wisp\\Embed\\Connection::finish($user, ["state" => $request["state"], "installationID" => $id(), "staffAssistantID" => $id(), "keyID" => $id(), "publicAssistantID" => $id()]); echo wp_json_encode([$kept, $request["shown"] === false && !Wisp\\Embed\\Connection::isShown(), !Wisp\\Embed\\Connection::isOutdated()]); update_option("wispConnection", $before, false); delete_option("wispWelcome");');
check("a reconnection keeps the choice, and a first connection starts with the team only", finished === "[true,true,true]", finished);

const outsiders = await Promise.all([staff(clerk, "GET", "attention"), staff({ headers: { "content-type": "application/json" } }, "POST", "session", {}), staff({ headers: { ...manager.headers, "x-wp-nonce": "0" } }, "POST", "proposals", { tool: "proposeStockChange", arguments: { productID, stock: 9 } })]);
check("a subscriber, a stranger and a request without the nonce are refused", outsiders.every((answer) => [401, 403].includes(answer.status)), outsiders.map((answer) => answer.status));

const requestID = crypto.randomUUID();
const wanted = { requestID, tool: "requestRestock", arguments: { productID }, contact: "ana@mail.example" };
const sent = await visitor("requests", wanted);
check("a visitor's request is stored once, whatever the retries", sent.status === 200 && (await visitor("requests", wanted)).status === 200 && (await stockOf(productID))?.peopleWaiting === 1);
check("a reused ID with another contact, a wrong contact and another site are refused", (await visitor("requests", { ...wanted, contact: "bob@mail.example" })).status === 422 && (await visitor("requests", { ...wanted, requestID: crypto.randomUUID(), contact: "ana" })).body.error === "contactNeeded" && (await visitor("requests", { ...wanted, requestID: crypto.randomUUID() }, "https://elsewhere.example")).status === 422);
await visitor("requests", { ...wanted, requestID: crypto.randomUUID(), contact: "06 39 98 20 11" });
const seen = JSON.stringify([(await staff(manager, "POST", "tools/readRequests", { arguments: {} })).body, (await staff(manager, "GET", "attention")).body]);
check("the staff Assistant reads how many people wait, never who", seen.includes("2 people") && !/mail\.example|06 39/.test(seen));

const [stock, price, message] = [await propose(manager, "proposeStockChange", { productID, stock: 8, reason: "Delivery" }), await propose(manager, "proposePriceChange", { productID, price: 1190 }), await propose(manager, "draftRestockMessage", { productID, message: "Hello, the Norr is back." })];
const twice = await Promise.all([apply(manager, stock, { stock: 6 }), apply(manager, stock, { stock: 7 }), apply(manager, stock, { stock: 6 })]);
const now = await stockOf(productID);
check("three approvals at once change the stock once", twice.every((answer) => proposalSchema.parse(answer.body).state === "applied") && (now?.stock === 6 || now?.stock === 7), now?.stock);
const first = await propose(manager, "proposeStockChange", { productID, stock: 3, reason: "Count" });
const same = await propose(manager, "proposeStockChange", { productID, stock: 4, reason: "Count" });
check("a newer card for the same thing takes the place of the first one", proposalSchema.parse((await apply(manager, first)).body).state === "replaced" && (await stockOf(productID))?.stock === now?.stock);
await php(`wc_update_product_stock(${productID}, 1, 'decrease');`);
check("a card says that it is out of date before it is pressed", proposalSchema.parse((await staff(manager, "GET", `proposals/${same.proposalID}`)).body).outdated === true);
check("another change to the same stock is out of date, a change to the price is not", proposalSchema.parse((await apply(manager, same)).body).state === "stale" && proposalSchema.parse((await apply(manager, price)).body).state === "applied" && (await stockOf(productID))?.price.includes("1,190") === true);
await php(`wc_update_product_stock(${productID}, 1, 'increase');`);
const wrong: { status: number }[] = [];
for (const value of [-1, 1.5, 100_000, "many"]) {
  wrong.push(await apply(manager, await propose(manager, "proposeStockChange", { productID, stock: 5, reason: "Count" }), { stock: value }));
}
check("impossible values change nothing", wrong.every((answer) => answer.status === 422) && (await stockOf(productID))?.stock === now?.stock);

const priceOf = async () => z.object({ regular: z.string(), sale: z.string(), starts: z.number().nullable(), ends: z.number().nullable(), shown: z.string() }).parse(JSON.parse(await php(String.raw`$product = wc_get_product(${productID}); echo wp_json_encode([...Wisp\Embed\Sale::of($product), "shown" => $product->get_price()]);`)));
const setPrice = (regular: string) => php(String.raw`global $wpdb; $wpdb->query("DELETE FROM {$wpdb->prefix}wispPrices WHERE productID = ${productID}"); $long = gmdate("Y-m-d H:i:s", time() - 40 * DAY_IN_SECONDS); $wpdb->insert($wpdb->prefix . "wispPrices", ["productID" => ${productID}, "price" => "1290", "createdAt" => $long]); Wisp\Embed\Sale::put(wc_get_product(${productID}), ["regular" => "${regular}", "sale" => "", "starts" => null, "ends" => null]);`);
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
await setPrice("1400");
const raised = await propose(manager, "proposeSale", { productID, salePrice: 999.5 });
check("a sale after a rise never offers to lower the regular price for good", raised.outcomes.map((entry) => entry.key).join() === "asIs" && raised.note.includes("1,290"), raised.note);
await setPrice("1290");
const sale = await propose(manager, "proposeSale", { productID, salePrice: 999.5, regularPrice: 1400, ends: day(5) });
check("a raised price cannot be crossed out unnoticed: the card gives the lowest price of 30 days", sale.note.includes("1,290") && sale.note.includes("1,400") && !sale.note.includes("not known") && sale.outcomes.map((entry) => entry.key).join() === "lawful,asIs", sale.note);
const [wrongSale, wrongDate, ambiguous] = await Promise.all([apply(manager, sale, { salePrice: "1500" }), apply(manager, sale, { ends: "31/12/2027" }), apply(manager, sale, { salePrice: "1,000" })]);
check("a sale above the regular price, a wrong date and an ambiguous amount change nothing", [wrongSale, wrongDate, ambiguous].every((answer) => answer.status === 422) && (await priceOf()).sale === "", JSON.stringify([wrongSale.body, wrongDate.body, ambiguous.body]));
const onSale = proposalSchema.parse((await apply(manager, sale, { outcome: "lawful" })).body);
const during = await priceOf();
check("one card sets the regular price, the sale price with cents and the last day", onSale.state === "applied" && during.regular === "1290" && Number(during.sale) === 999.5 && Number(during.shown) === 999.5 && new Date((during.ends ?? 0) * 1000).toLocaleString("sv-SE", { timeZone: "Europe/Paris" }) === `${day(5)} 23:59:59`, JSON.stringify(during));
check("the approved card shows the price that was written, not the one it proposed", onSale.fields.find((field) => field.name === "regularPrice")?.value === "1290" && (onSale.summary ?? "").includes("€999.50 instead of €1,290.00"), onSale.summary);
const page = await (await fetch(`${shop}/product/norr-50-mm-f-1-2/`)).text();
check("the site crosses out the regular price", /<del[^>]*>[^]*?1,290[^]*?<\/del>/.test(page));
const ended = proposalSchema.parse((await apply(manager, await propose(manager, "proposeSaleEnd", { productID }))).body);
const after = await priceOf();
check("ending the sale brings the regular price back, and undoing it brings the sale back", ended.state === "applied" && after.shown === "1290" && after.sale === "" && (await staff(manager, "POST", `log/${ended.entryID ?? ""}/undo`, {})).status === 200 && JSON.stringify(await priceOf()) === JSON.stringify(during));
const undoneSale = await staff(manager, "POST", `log/${onSale.entryID ?? ""}/undo`, {});
const restored = await priceOf();
check("undoing the sale gives both prices back", undoneSale.status === 200 && restored.regular === "1290" && restored.sale === "" && restored.ends === null, JSON.stringify(restored));
const again = await propose(manager, "proposeSale", { productID, salePrice: 999.5, regularPrice: 1400 });
check("a sale undone at once leaves no trace in the price history", again.note.includes("That is €1,290.00"), again.note);
const planned = proposalSchema.parse((await apply(manager, await propose(manager, "proposeSale", { productID, salePrice: 1000, starts: day(3), ends: day(9) }))).body);
check("a sale planned for later does not change the price yet", planned.state === "applied" && (await priceOf()).shown === "1290", planned.summary);
const longer = await propose(manager, "proposeSale", { productID, salePrice: 1000, starts: day(3), ends: day(12) });
check("new dates alone bring no warning and no choice", longer.outcomes.length === 0 && longer.note.includes("Only the dates change"), longer.note);

const entry = proposalSchema.parse(twice[0]?.body).entryID ?? "";
const undone = await staff(manager, "POST", `log/${entry}/undo`, {});
check("undoing gives the old stock back, once", logEntrySchema.parse(undone.body).undone && (await staff(manager, "POST", `log/${entry}/undo`, {})).status === 200 && (await stockOf(productID))?.stock === 0);
const later = proposalSchema.parse((await apply(manager, await propose(manager, "proposeStockChange", { productID, stock: 5, reason: "Delivery" }))).body);
await php(`wc_update_product_stock(${productID}, 1, 'decrease');`);
check("undoing never overwrites a sale made since", (await staff(manager, "POST", `log/${later.entryID ?? ""}/undo`, {})).status === 422 && (await stockOf(productID))?.stock === 4);

check("the message is a draft until a person sends it", proposalSchema.parse((await apply(manager, message)).body).state === "applied" && await php('echo count(get_option("wispExampleMail", []));') === "0");
const delivered = z.object({ sent: z.number(), toCall: z.array(z.string()), mail: z.array(z.object({ to: z.string(), message: z.string() })) }).parse(JSON.parse(await php(String.raw`wp_set_current_user(1); $drafts = Wisp\Embed\Visitors::drafts(); $result = Wisp\Embed\Visitors::send($drafts[0]["messageID"]); try { Wisp\Embed\Visitors::send($drafts[0]["messageID"]); } catch (Throwable $error) {} echo wp_json_encode([...$result, "mail" => get_option("wispExampleMail")]);`)));
check("sending writes one e-mail to each person once, and lists the phone numbers", delivered.sent === 1 && delivered.mail.length === 1 && delivered.mail[0]?.to === "ana@mail.example" && delivered.toCall.length === 1, JSON.stringify(delivered));

const resumed = z.object({ sent: z.number(), unsure: z.array(z.string()), mail: z.array(z.string()), left: z.string() }).parse(JSON.parse(await php(String.raw`wp_set_current_user(1); global $wpdb; delete_option("wispExampleMail"); $productID = ${soldOut}; wc_update_product_stock($productID, 3); $messageID = wp_generate_uuid4(); $long = gmdate("Y-m-d H:i:s", time() - 3600); foreach (["sending" => "stopped@mail.example", "open" => "left@mail.example"] as $state => $contact) { $wpdb->insert($wpdb->prefix . "wispRequests", ["requestID" => wp_generate_uuid4(), "productID" => $productID, "contact" => $contact, "digest" => "x", "openKey" => hash("sha256", $contact), "state" => $state, "createdAt" => $long]); } $wpdb->insert($wpdb->prefix . "wispMessages", ["messageID" => $messageID, "productID" => $productID, "body" => "Back", "recipients" => 2, "state" => "sending", "claimedAt" => $long, "createdAt" => $long]); $result = Wisp\Embed\Visitors::send($messageID); wc_update_product_stock($productID, 0); echo wp_json_encode([...$result, "mail" => array_column(get_option("wispExampleMail"), "to"), "left" => $wpdb->get_var("SELECT COUNT(*) FROM {$wpdb->prefix}wispRequests WHERE productID = $productID AND state != 'done'")]);`)));
check("a sending that stopped goes on, and names the person it stopped at", resumed.sent === 1 && resumed.mail.join() === "left@mail.example" && resumed.unsure.join() === "stopped@mail.example" && resumed.left === "0", JSON.stringify(resumed));

const vector = await php(String.raw`$pair = sodium_crypto_sign_seed_keypair(sodium_base642bin("nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A", SODIUM_BASE64_VARIANT_URLSAFE_NO_PADDING)); echo Wisp\Embed\Connection::signPass(["v" => 1, "passID" => Wisp\Embed\Connection::base64URL(str_repeat(chr(7), 32)), "keyID" => "0f8fad5b-d9cb-469f-a165-70867728950e", "assistantID" => "7c9e6679-7425-40de-944b-e07fc1f90ae7", "endUserID" => "staff-1", "issuedAt" => 1800000000, "expiresAt" => 1800000060], sodium_crypto_sign_secretkey($pair));`);
check("PHP signs a pass byte for byte like the service expects", vector.startsWith("wsp_") && readFileSync(new URL("../../service/tests/integration/backOfficeKeys.test.ts", import.meta.url), "utf8").includes(vector));

const crowd = await Promise.all(Array.from({ length: 6 }, () => visitor("requests", { requestID: crypto.randomUUID(), tool: "requestRestock", arguments: { productID: soldOut }, contact: "Twice@mail.example" })));
check("the same person asking six times at once waits once", crowd.every((answer) => answer.status === 200) && (await stockOf(soldOut))?.peopleWaiting === 1, crowd.map((answer) => answer.status));
const burst = await Promise.all(Array.from({ length: 45 }, (_, index) => visitor("requests", { requestID: crypto.randomUUID(), tool: "requestRestock", arguments: { productID: soldOut }, contact: `burst${index}@mail.example` })));
check("a burst of requests does not pass the limit", burst.filter((answer) => answer.status === 200).length <= 30 && burst.some((answer) => answer.status === 429), burst.filter((answer) => answer.status === 200).length);

await checkChanges({ manager, check, php, signIn, staff });

const helper = await signIn("helper");
const secretID = await php('echo get_page_by_path("secret-lens", OBJECT, "product")->ID;');
const seenByHelper = JSON.stringify((await staff(helper, "POST", "tools/readProducts", { arguments: {} })).body);
const others = await propose(manager, "proposeStockChange", { productID, stock: 9, reason: "Count" });
const refused = await Promise.all([staff(helper, "POST", "tools/readProductSheet", { arguments: { productID: secretID } }), staff(helper, "GET", `proposals/${others.proposalID}`), staff(helper, "POST", `proposals/${others.proposalID}/refuse`, {}), apply(helper, others)]);
check("someone who may not edit the whole shop has no staff Assistant", !seenByHelper.includes("Secret lens") && refused.every((answer) => answer.status === 403), refused.map((answer) => answer.status));

const content = await fetch(`${api}/content`, { headers: { origin: "http://localhost:5190" } });
const text = await content.text();
check("the content given to the Console is public, and readable by the Console only", content.headers.get("access-control-allow-origin") === "http://localhost:5190" && text.includes("Delivery and returns") && !/SECRET-DRAFT|buyer@mail|wp-admin/.test(text));
const edit = `${shop}/wp-admin/post.php?post=${productID}&action=edit`;
await php(`Wisp\\Embed\\Sale::put(wc_get_product(${productID}), ["regular" => "1290", "sale" => "", "starts" => null, "ends" => null]);`);
const form = await (await fetch(edit, { headers: manager.headers })).text();
const inputOf = (name: string) => new RegExp(`name="${name}"[^>]*value="([^"]*)"`).exec(form)?.[1]?.replaceAll("&quot;", '"') ?? "";
const approvedWhileOpen = await apply(manager, await propose(manager, "proposePriceChange", { productID, price: 1150 }));
const fields = new URLSearchParams({ _wpnonce: inputOf("_wpnonce"), _wp_http_referer: "/wp-admin/", woocommerce_meta_nonce: inputOf("woocommerce_meta_nonce"), action: "editpost", originalaction: "editpost", post_ID: productID, post_type: "product", post_status: "publish", original_post_status: "publish", post_title: "Norr 50 mm f/1.2 lens", content: "Typed by hand while the page was open.", "product-type": "simple", _regular_price: "1290", _sale_price: "", _sale_price_dates_from: "", _sale_price_dates_to: "", _stock_status: "instock", _manage_stock: "yes", wispLoaded: inputOf("wispLoaded") });
const { "content-type": _type, ...session } = manager.headers;
await fetch(`${shop}/wp-admin/post.php`, { method: "POST", redirect: "manual", headers: session, body: fields });
const saved = await php(`$product = wc_get_product(${productID}); echo $product->get_name(), "|", $product->get_regular_price(), "|", $product->get_description();`);
check("saving a page that was open before an approval keeps the approved price and the typed text", approvedWhileOpen.status === 200 && saved === "Norr 50 mm f/1.2 lens|1150|Typed by hand while the page was open.", `${saved} ${inputOf("wispLoaded")} ${JSON.stringify(approvedWhileOpen.body).slice(0, 300)}`);
await php(`$product = wc_get_product(${productID}); $product->set_name("Norr 50 mm f/1.2"); $product->save(); delete_option("wispConnection");`);
const closed = await Promise.all([staff(manager, "GET", "attention"), staff(manager, "POST", "tools/readProducts", { arguments: {} }), visitor("tools/readStock", { arguments: {} }), fetch(`${api}/public/alive`)]);
check("once disconnected, the pages that are still open get nothing more", closed.every((answer) => answer.status === 410), closed.map((answer) => answer.status));
await php('require_once ABSPATH . "wp-admin/includes/user.php"; wp_delete_user(get_user_by("login", "helper")->ID); remove_role("wispHelper"); foreach (["secret-lens", "sold-out-cap"] as $slug) { wc_get_product(get_page_by_path($slug, OBJECT, "product")->ID)->delete(true); }');
process.exitCode = Math.min(failures, 1);
