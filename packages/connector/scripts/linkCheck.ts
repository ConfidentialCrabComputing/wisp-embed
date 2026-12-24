import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { f8Business } from "../demo/f8.js";
import { priceOf } from "../demo/f8Prices.js";
import type { Message, Sale, ShopProduct, ShopRequest } from "../demo/f8.js";
import { linkShop } from "../demo/f8Shop.js";
import type { PendingChange } from "../demo/f8Shop.js";
import { rows } from "../node/business.js";
import type { Arguments, StaffMember } from "../node/business.js";
import { createEngine } from "../node/engine.js";

const port = process.env.WISP_SHOP_PORT;
if (!port || port === "8480") {
  throw new Error("These checks change the whole shop. Start a second one, and give its port as WISP_SHOP_PORT.");
}
const compose = fileURLToPath(new URL("../wordpress/compose.yaml", import.meta.url));
const [maud] = f8Business.staff as [StaffMember];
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
  const { stdout } = await promisify(execFile)("docker", ["compose", "-f", compose, "run", "--rm", "-T", "cli", "php", "-d", "memory_limit=512M", "/usr/local/bin/wp", "eval", `$norr = wispProducts()["norr-50-f12"]; ${code}`]);
  return stdout.trim();
}

let pending: PendingChange | undefined;
const engine = createEngine(f8Business, undefined, () => undefined);
const link = await linkShop(engine, `http://localhost:${port}`, { before: false, remember: () => undefined, keep: (next) => (pending = next) });
if (!link.connected()) {
  throw new Error("The shop does not answer");
}
await link.reset();
const product = (productID: string) => rows<ShopProduct>(engine.data(), "products").find((item) => item.recordID === productID) as ShopProduct;
const lens = "norr-50-f12";
const fresh = async () => {
  await new Promise((resolve) => setTimeout(resolve, 750));
  await link.refresh();
};
const propose = (tool: string, args: Arguments) => link.change(maud.name, () => engine.propose(tool, args, maud));
const approve = async (tool: string, args: Arguments, values: Record<string, unknown> = {}) => {
  const proposal = await propose(tool, args);
  return link.change(maud.name, () => engine.apply(proposal.proposalID, { outcome: proposal.outcomes.at(-1)?.key, ...values }, maud));
};
const prices = () => php('$norr = wc_get_product($norr->get_id()); echo implode("|", [$norr->get_regular_price(), $norr->get_sale_price(), $norr->get_price(), $norr->get_stock_quantity()]);');

check("the whole catalogue is in both, with pictures", engine.data().products?.length === rows(engine.data(), "products").length && (await php('echo count(array_filter(array_map(fn ($key) => wispProducts()[$key]->get_image_id(), ["norr-50-f12", "sac-tournee-18", "halden-28-f2"])));')) === "3", rows(engine.data(), "products").length);
check("a product with stock can be bought in WooCommerce", (await php('echo count(array_filter(wispProducts(), fn ($one) => $one->is_in_stock() !== ($one->get_stock_quantity() > 0)));')) === "0");
check("the people waiting are the same", rows<ShopRequest>(engine.data(), "requests").filter((entry) => entry.kind === "restock").length === 8 && (await php('echo Wisp\\Embed\\Shop::waiting()[$norr->get_id()];')) === "8");

await php('$norr->set_regular_price("1200"); $norr->save(); wc_update_product_stock($norr, 7, "set");');
await fresh();
check("a price and a stock changed in WooCommerce reach F/8, with a line in its log", product(lens).regular === 1200 && product(lens).stock === 7 && engine.office(maud).log.some((entry) => entry.staffName !== maud.name && entry.title.includes("€1,290 → €1,200")));

const sale = await approve("proposeSale", { productID: lens, salePrice: 999.9 });
check("a sale approved in F/8 reaches WooCommerce", sale.state === "applied" && (await prices()) === "1200|999.9|999.9|7", await prices());
await link.change(maud.name, () => engine.undo(sale.entryID ?? "", maud));
check("undoing it in F/8 undoes it in WooCommerce", (await prices()) === "1200||1200|7", await prices());

const waitingCard = await propose("proposePriceChange", { productID: lens, price: 1100 });
await php('$norr->set_regular_price("1250"); $norr->save();');
const stale = await link.change(maud.name, () => engine.apply(waitingCard.proposalID, {}, maud));
check("a card made before a change in WooCommerce does not overwrite it", stale.state === "stale" && (await prices()).startsWith("1250|"));

const orderID = crypto.randomUUID();
const order = { requestID: orderID, tool: "placeOrder", arguments: { items: [{ productID: lens, mount: "Sony E", quantity: 2, price: 1250 }, { productID: "takumi-50-f18-serviced", quantity: 1, price: priceOf(product("takumi-50-f18-serviced")) }], total: 2 * 1250 + priceOf(product("takumi-50-f18-serviced")), name: "Ana Prats", address: "3 rue Kervégan, Nantes" }, contact: "ana@mail.example" };
await link.change("A visitor", () => engine.publicRequest(order));
await link.change("A visitor", () => engine.publicRequest(order));
const orders = await php(`$found = wc_get_orders(["meta_key" => "wispSaleID", "meta_value" => "${orderID}"]); echo count($found), "|", $found[0]->get_total(), "|", $found[0]->get_status(), "|", wc_get_product($norr->get_id())->get_stock_quantity();`);
check("an order on the F/8 site is one order in WooCommerce, and takes the stock once", orders === `1|${(2 * 1250 + priceOf(product("takumi-50-f18-serviced"))).toFixed(2)}|processing|5` && product(lens).stock === 5 && product("takumi-50-f18-serviced").stock === 0, orders);
const lostID = crypto.randomUUID();
const single = { ...order, requestID: lostID, arguments: { ...order.arguments, total: 1250, items: [{ productID: lens, mount: "Sony E", quantity: 1, price: 1250 }] } };
const realFetch = globalThis.fetch;
globalThis.fetch = async (address, options) => {
  const answer = await realFetch(address, options);
  if (String(address).endsWith("/changes")) {
    globalThis.fetch = realFetch;
    throw new TypeError("The connection closed before the answer");
  }
  return answer;
};
const lost = await link.change("A visitor", () => engine.publicRequest(single)).catch((error: Error) => error.message);
const retried = await link.change("A visitor", () => engine.publicRequest(single));
const once = await php(`echo count(wc_get_orders(["meta_key" => "wispSaleID", "meta_value" => "${lostID}"])), "|", wc_get_product($norr->get_id())->get_stock_quantity();`);
check("when the answer is lost, ordering again gives the same order and takes the stock once", String(lost).includes("confirmed") && String(retried).includes("confirmed") && once === "1|4", `${lost} ${once}`);
const breakAfter = (calls: number) => {
  let left = calls;
  globalThis.fetch = async (address, options) => {
    const answer = await realFetch(address, options);
    if (String(address).endsWith("/changes") || left < calls) {
      left -= 1;
      if (left === 0) {
        globalThis.fetch = realFetch;
      }
      throw new TypeError("The connection closed before the answer");
    }
    return answer;
  };
};
const delivery = await approve("proposePurchaseOrder", { productID: "halden-28-f2", quantity: 4 });
const supplierOrder = rows(engine.data(), "orders").find((entry) => entry.productID === "halden-28-f2");
const receipt = await propose("receiveOrder", { orderID: supplierOrder?.recordID });
const stockBefore = product("halden-28-f2").stock;
breakAfter(2);
const away = await link.change(maud.name, () => engine.apply(receipt.proposalID, { received: 2 }, maud)).catch((error: Error) => error.message);
await link.refresh();
await new Promise((resolve) => setTimeout(resolve, 4100));
await link.refresh();
const received = rows(engine.data(), "orders").find((entry) => entry.recordID === supplierOrder?.recordID)?.received;
check("a delivery whose answer is lost, with the shop away just after, is counted once on both sides", delivery.state === "applied" && String(away).includes("did not confirm") && received === 2 && product("halden-28-f2").stock === stockBefore + 2, `${away} ${received} ${product("halden-28-f2").stock}`);
await php('wc_update_product_stock($norr, 5, "set");');
const cheaper = await link.change("A visitor", () => engine.publicRequest({ ...order, requestID: crypto.randomUUID(), arguments: { ...order.arguments, total: 10, items: [{ productID: lens, mount: "Sony E", quantity: 1, price: 1250 }] } })).catch((error: Error) => error.message);
check("an order at another price than the one shown is refused, with the new total", String(cheaper).includes("The total is now €1,250"), cheaper);
await approve("shipSale", { saleID: orderID });
check("shipping it in F/8 completes it in WooCommerce", (await php(`echo wc_get_orders(["meta_key" => "wispSaleID", "meta_value" => "${orderID}"])[0]->get_status();`)) === "completed" && rows<Sale>(engine.data(), "sales").find((entry) => entry.recordID === orderID)?.state === "shipped");
const tooMany = await link.change("A visitor", () => engine.publicRequest({ ...order, requestID: crypto.randomUUID(), arguments: { ...order.arguments, items: [{ productID: lens, mount: "Sony E", quantity: 6, price: 1250 }] } })).catch((error: Error) => error.message);
check("nobody orders more than the stock", tooMany.includes("Only 5"), tooMany);

await approve("draftRestockMessage", { productID: lens, message: "The Norr is back in stock." });
const [draft] = rows<Message>(engine.data(), "messages").filter((entry) => entry.state === "draft");
check("a draft written in F/8 waits on the Wisp page of WordPress too", (await php('echo count(Wisp\\Embed\\Visitors::drafts());')) === "1");
await php('delete_option("wispExampleMail");');
await php('wc_update_product_stock($norr, 0, "set");');
await fresh();
const early = await propose("sendMessage", { messageID: draft?.recordID }).catch((error: Error) => error.message);
check("nobody is told that a product is back while it is out of stock", String(early).includes("nobody was written to"));
await php('wc_update_product_stock($norr, 5, "set"); global $wpdb; $wpdb->query("UPDATE {$wpdb->prefix}wispRequests SET contact = \'06 39 98 20 11\' WHERE contact = \'claire.b@mail.example\'");');
await fresh();
const sent = await approve("sendMessage", { messageID: draft?.recordID });
const calls = rows(engine.data(), "outbox");
check("the log tells what left, and a phone number becomes a call to make", calls.length === 1 && calls[0]?.contact === "06 39 98 20 11" && calls[0].state === "toCall" && engine.office(maud).log.some((entry) => entry.title.includes("e-mails sent 7, calls to make 1")), JSON.stringify(calls));
check("sending it writes to each person once, and empties both lists", sent.state === "applied" && (await php('echo count(get_option("wispExampleMail", [])), "|", count(Wisp\\Embed\\Shop::waiting()), "|", count(Wisp\\Embed\\Visitors::drafts());')) === "7|0|0" && !engine.office(maud).log.some((entry) => entry.title.startsWith("Message sent") && entry.undoable));

await php('$new = new WC_Product_Simple(); $new->set_name("Strap <b>red</b>"); $new->set_regular_price("49"); $new->set_status("publish"); $new->save();');
await fresh();
const added = rows<ShopProduct>(engine.data(), "products").find((item) => item.name.startsWith("Strap"));
check("a product added in WooCommerce appears in F/8", added?.regular === 49 && added.published && !added.counted, added?.recordID);
await php('foreach (wispProducts() as $key => $one) { if (str_starts_with($key, "strap")) { $one->set_catalog_visibility("hidden"); $one->save(); } }');
await fresh();
check("a product hidden there is not public in F/8", !JSON.stringify(engine.publicRead("readStock", { search: "strap" })).includes("Strap"));
await php('foreach (wispProducts() as $key => $one) { if (str_starts_with($key, "strap")) { $one->delete(true); } }');
await fresh();
check("a product removed there leaves F/8", !rows<ShopProduct>(engine.data(), "products").some((item) => item.name.startsWith("Strap")));
await php(String.raw`global $wpdb; $wpdb->insert($wpdb->prefix . "wispRequests", ["requestID" => wp_generate_uuid4(), "productID" => $norr->get_id(), "contact" => "06 39 98 77 01", "digest" => "x", "openKey" => "x", "state" => "open", "createdAt" => gmdate("Y-m-d H:i:s")]); wp_set_current_user(1); $draft = Wisp\Embed\Proposals::propose("draftRestockMessage", ["productID" => $norr->get_id(), "message" => "It is back in stock."]); Wisp\Embed\Proposals::apply($draft["proposalID"], ["outcome" => "send"]);`);
await fresh();
const call = structuredClone(rows(engine.data(), "outbox").find((entry) => entry.contact === "06 39 98 77 01"));
if (call) {
  await approve("markCalled", { messageID: call.recordID });
}
check("a call to make after a message sent from WordPress is in F/8, and leaves both lists once made", call?.state === "toCall" && !(await php(String.raw`echo wp_json_encode(Wisp\Embed\Visitors::calls());`)).includes("77 01"));

const heldStock = product("sac-tournee-18").stock;
breakAfter(99);
const sold = { ...single, requestID: crypto.randomUUID(), arguments: { ...single.arguments, total: 185, items: [{ productID: "sac-tournee-18", quantity: 1, price: 185 }] } };
await link.change("A visitor", () => engine.publicRequest(sold)).catch(() => undefined);
globalThis.fetch = realFetch;
const restarted = createEngine(f8Business, engine.snapshot(), () => undefined);
const again = await linkShop(restarted, `http://localhost:${port}`, { before: true, remember: () => undefined, pending: structuredClone(pending), keep: () => undefined });
await again.change("A visitor", () => restarted.publicRequest(sold));
check("after a restart in the middle of an order, asking again gives that same order", rows<ShopProduct>(restarted.data(), "products").find((item) => item.recordID === "sac-tournee-18")?.stock === heldStock - 1 && rows(restarted.data(), "sales").filter((entry) => entry.recordID === sold.requestID).length === 1);

const alone = createEngine(f8Business, undefined, () => undefined);
alone.publicRequest({ ...sold, requestID: crypto.randomUUID() });
await linkShop(alone, `http://localhost:${port}`, { before: false, remember: () => undefined, keep: () => undefined });
check("an order taken before the two met goes to the shop and takes its stock", rows<ShopProduct>(alone.data(), "products").find((item) => item.recordID === "sac-tournee-18")?.stock === heldStock - 2 && rows<Sale>(alone.data(), "sales").every((entry) => entry.lines.length === 0));
await link.refresh();
await link.reset();
await approve("proposePurchaseOrder", { productID: lens, quantity: 12, expected: "2027-01-04" });
await php('wc_update_product_stock($norr, 0, "set");');
await fresh();
await php('delete_option("wispExampleMail");');
await approve("draftRestockMessage", { productID: lens, message: "The Norr comes back around 4 January." }, { outcome: "send" });
const news = await php('echo count(get_option("wispExampleMail", [])), "|", array_sum(Wisp\\Embed\\Shop::waiting()), "|", get_option("wispExampleMail")[0]["subject"] ?? "";');
check("one approval in F/8 sends the date to everyone who waits, and keeps them on the list", /^8\|8\|News about/.test(news), news);
const known = await php(String.raw`wp_set_current_user(1); echo wp_json_encode(Wisp\Embed\Shop::read("readProducts", ["search" => "norr"])["products"][0]["onOrder"]), wc_get_product($norr->get_id())->get_availability()["availability"];`);
check("an order from a supplier recorded in F/8 is known in WooCommerce, to the Assistant and on the site", known.includes('"quantity":12') && known.includes("back around 4 January"), known);
await link.reset();
check("starting the example over resets both", (await prices()) === "1290||1290|0" && product(lens).regular === 1290, await prices());
const question = rows<ShopRequest>(engine.data(), "requests").find((entry) => entry.kind === "question" && entry.state === "open");
const answered = await approve("draftAnswer", { requestID: question?.recordID ?? "", message: "Hello Lou, the ring is sold on its own. F/8 Supply" });
await fresh();
check("F/8 sends its answer to a visitor itself, since the shop does not", answered.state === "applied" && rows(engine.data(), "outbox").some((message) => JSON.stringify(message).includes(question?.contact ?? "none") && JSON.stringify(message).includes("toSend")));

process.exitCode = Math.min(failures, 1);
