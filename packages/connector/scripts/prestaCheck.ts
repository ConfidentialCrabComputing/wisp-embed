import { z } from "zod";
import { logEntrySchema, proposalSchema } from "../src/contract.js";
import type { Proposal } from "../src/contract.js";
import { check, finish } from "./checks.js";
import { closeBrowser, inShop, php, shop, signIn } from "./localPrestaShop.js";

/* The checks of the PrestaShop module, in the real back office and on the real shop. */
const id = "11111111-1111-4111-8111-111111111111";
const connected = (visitors: boolean) => php(`Module::getInstanceByName('wispembed'); Wisp\\Embed\\Store::keep('WISP_CONNECTION', ['secret' => 'none', 'connectedAt' => 'now', 'version' => Wisp\\Embed\\VERSION, 'visitors' => ${String(visitors)}, 'installationID' => '${id}', 'staffAssistantID' => '${id}', 'keyID' => '${id}', 'publicAssistantID' => '${id}']);`);
await connected(false);
const [owner, helper] = await Promise.all([signIn("owner@shop.example", "owner-local-1"), signIn("manager@shop.example", "manager-local-1")]);

const use = async (action: string, input: object = {}) => JSON.stringify((await owner.call("POST", "tools/useAction", { arguments: { action, input } })).body);
const ask = (action: string, input: object) => owner.call("POST", "proposals", { tool: "proposeAction", arguments: { action, input } });
const card = async (action: string, input: object) => proposalSchema.parse((await ask(action, input)).body);
const apply = async (proposal: Proposal, values: object = {}) => owner.call("POST", `proposals/${proposal.proposalID}/apply`, { values });
const done = async (proposal: Proposal, values: object = {}) => proposalSchema.parse((await apply(proposal, values)).body);
const undo = (proposal: Proposal) => owner.call("POST", `log/${proposal.entryID ?? ""}/undo`, {});
const about = (proposal: Proposal) => JSON.stringify(proposal.about);

const actions = z.object({ actions: z.array(z.object({ action: z.string() })) }).parse((await owner.call("POST", "tools/readActions", { arguments: { search: "" } })).body).actions.map((entry) => entry.action);
check("the shop and the other modules give their actions", actions.some((name) => name.startsWith("shop/")) && actions.some((name) => name.startsWith("ps_")), actions.length);
check("the actions of other modules run here", (await use("ps_ask_ai/get_catalog_health")).includes("total_products"));

const mug = 7;
await php(`foreach (['product', 'product_shop'] as $table) { Db::getInstance()->execute('UPDATE ' . _DB_PREFIX_ . "$table SET price = 10 WHERE id_product = ${mug}"); }`);
const priceOf = async () => z.object({ answer: z.object({ price: z.number(), price_now: z.number(), stock: z.number() }) }).parse(JSON.parse(await use("shop/product-get", { id: mug }))).answer;
const before = await priceOf();
const price = await card("shop/product-update", { id: mug, price: 14.9 });
check("the card shows the product and its former price", about(price).includes("Mug The adventure begins") && String(price.fields[0]?.before) === String(before.price), about(price));
const priced = await done(price, { price: "15.90" });
check("the price that the person typed is the one of the site, with tax", priced.state === "applied" && before.price === 12 && (await priceOf()).price === 15.9 && (await php(`echo (float) Db::getInstance()->getValue('SELECT price FROM ' . _DB_PREFIX_ . 'product WHERE id_product = ${mug}');`)) === "13.25", (await priceOf()).price);
const twice = await card("shop/product-update", { id: mug, short_text: "A mug for the road." });
const both = (await Promise.all([apply(twice), apply(twice), apply(twice)])).map((answer) => proposalSchema.parse(answer.body));
check("three approvals at once write once, and all get the same answer", both.every((answer) => answer.state === "applied") && new Set(both.map((answer) => answer.entryID)).size === 1, both.map((answer) => answer.state));
await undo(both[0] ?? twice);
check("approving again writes nothing more", (await done(price)).entryID === priced.entryID);
check("undoing brings the former price back", logEntrySchema.parse((await undo(priced)).body).undone && (await priceOf()).price === before.price);

const sale = await card("shop/product-sale-create", { id: mug, percent_off: 20, last_day: "2027-01-31" });
const onSale = await done(sale);
check("a sale names its product, and lowers the price", about(sale).includes("Mug The adventure begins") && (await priceOf()).price_now === Math.round(before.price * 80) / 100, about(sale));
await undo(onSale);
check("undoing the sale brings the regular price back", (await priceOf()).price_now === before.price);

const late = await card("shop/product-update-stock", { id: mug, stock: 12 });
await done(await card("shop/product-update", { id: mug, name: "Mug The adventure goes on" }));
check("the card of the stock shows how many there were", String(late.fields[0]?.before) === String(before.stock), JSON.stringify(late.fields));
check("a card is out of date when the product changed meanwhile", (await done(late)).state === "stale" && (await priceOf()).stock === before.stock);

const coupon = await done(await card("shop/coupon-create", { code: "garance10", percent_off: 10, last_day: "2027-01-31", uses_per_person: 1 }));
check("a promo code works, and undoing removes it", (await use("shop/coupons-query")).includes('"code":"GARANCE10","discount":"10%"') && (await undo(coupon)).status === 200 && !(await use("shop/coupons-query")).includes("GARANCE10"));

const orders = await use("shop/orders-query");
check("the model reads the orders, never the buyer", orders.includes("[hidden]") && !/DOE|John/i.test(orders), orders.slice(0, 220));
const orderID = Number(/"id":(\d+)/.exec(orders)?.[1]);
const ship = await card("shop/order-update-state", { id: orderID, state: "Processing in progress" });
check("the person sees the buyer, and that it cannot be taken back", about(ship).includes("John DOE") && ship.note.includes("cannot take this back"), about(ship));
const shipped = await done(ship);
check("the order moves on, and no undo is offered", shipped.state === "applied" && shipped.undoable === false && (await use("shop/order-get", { id: orderID })).includes("Processing in progress"));

const refused = await Promise.all([ask("shop/product-update", { id: 99999, price: 3 }), ask("shop/coupon-create", { code: "NOPE" }), ask("ps_ask_ai/clear_cache", {}), ask("shop/none", {})]);
check("a missing value, an action that is off and an invented one are refused", refused.slice(1).every((answer) => answer.status === 422), refused.map((answer) => answer.status));
check("an employee without the right on this page gets nothing", (await helper.call("POST", "tools/readActions", { arguments: {} })).status === 0);
const forged = await owner.page.evaluate(async () => {
  const { wispStaff } = window as unknown as { wispStaff: { base: string } };
  return (await fetch(`${wispStaff.base}/proposals`, { method: "POST", body: "{}" })).status;
});
check("a request without the header of the panel is refused", forged === 403, forged);

const api = `${shop}/index.php?fc=module&module=wispembed&controller=api&route=`;
const home = async () => (await fetch(`${shop}/`)).text();
check("visitors see nothing before the shop shows it", !(await home()).includes("/embed/v1/") && (await (await fetch(`${api}/shown`)).json() as { previewed: boolean }).previewed);
await connected(true);
const visitor = { cookie: "" };
const call = async (route: string, body: object, origin = shop) => {
  const answer = await fetch(api + route, { method: "POST", headers: { origin, "content-type": "application/json", cookie: visitor.cookie }, body: JSON.stringify(body) });
  visitor.cookie = answer.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ") || visitor.cookie;
  return { status: answer.status, body: JSON.stringify(await answer.json()) };
};
check("then every page has it", (await home()).includes("/embed/v1/"));
const stock = await call("/public/tools/readStock", { arguments: { search: "hummingbird t-shirt" } });
const version = /"productID":"(1-\d+)"/.exec(stock.body)?.[1] ?? "";
check("a visitor reads the products with their versions", version !== "" && stock.body.includes("Hummingbird printed t-shirt"), stock.body.slice(0, 200));
const added = await call("/cart/add", { productID: version, quantity: 2 });
const more = await call("/cart/set", { lineID: version, quantity: 3 });
const empty = await call("/cart/set", { lineID: version, quantity: 0 });
check("the basket fills, changes and empties", added.body.includes('"quantity":2') && more.body.includes('"quantity":3') && empty.body.includes('"lines":[]'), added.body.slice(0, 200));
check("a product with versions asks for one, and too many are refused", (await call("/cart/add", { productID: "1", quantity: 1 })).status === 422 && (await call("/cart/add", { productID: "999999", quantity: 1 })).status === 422);
await php(`Db::getInstance()->execute('UPDATE ' . _DB_PREFIX_ . "product_shop SET visibility = 'none' WHERE id_product = ${mug}");`);
check("a product that the site hides can neither be read nor added", !(await call("/public/tools/readStock", { arguments: { productIDs: [String(mug)] } })).body.includes("Mug") && (await call("/cart/add", { productID: String(mug), quantity: 1 })).status === 422);
check("another site cannot fill the basket", (await call("/cart/add", { productID: version, quantity: 1 }, "https://evil.example")).status === 403);
const content = await (await fetch(`${api}/content`)).text();
check("the reference files are the products and the public pages", content.includes("products-1.md") && content.includes("terms-and-conditions"), content.length);

await php("Module::getInstanceByName('wispembed'); Wisp\\Embed\\Connection::forget();");
check("once disconnected, the open pages get nothing more", (await call("/public/tools/readStock", { arguments: {} })).status === 410 && (await owner.call("GET", "attention")).status === 410);
await inShop("php", "-d", "memory_limit=1G", "bin/console", "prestashop:module", "uninstall", "wispembed");
check("uninstalling leaves no table behind", (await php("echo count(Db::getInstance()->executeS('SHOW TABLES LIKE \"%wisp%\"'));")) === "0");
await inShop("php", "-d", "memory_limit=1G", "bin/console", "prestashop:module", "install", "wispembed");
await closeBrowser();
finish();
