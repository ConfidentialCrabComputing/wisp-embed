import { z } from "zod";
import { proposalSchema } from "../src/contract.js";
import type { Proposal } from "../src/contract.js";

export interface ShopUnderTest<Person> {
  manager: Person;
  check: (name: string, passed: boolean, detail?: unknown) => void;
  php: (code: string) => Promise<string>;
  signIn: (name: string) => Promise<Person>;
  staff: (person: Person, method: "GET" | "POST", path: string, body?: object) => Promise<{ status: number; body: unknown }>;
}

const variationSchema = z.object({ productID: z.string(), variation: z.string(), stock: z.number().nullable(), regularPrice: z.string(), sale: z.object({ price: z.string(), ends: z.string().nullable() }).nullable() });
const productsSchema = z.object({ products: z.array(z.object({ productID: z.string(), name: z.string(), categories: z.array(z.string()), stock: z.number().nullable(), regularPrice: z.string(), sale: z.object({ price: z.string() }).nullable(), published: z.boolean(), variations: z.array(variationSchema).optional() })) });
const couponsSchema = z.object({ coupons: z.array(z.object({ couponID: z.string(), code: z.string(), discount: z.string(), minimum: z.string(), usesAllowed: z.number(), usesPerPerson: z.number(), ends: z.string().nullable(), works: z.boolean() })) });
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

const setUp = String.raw`
$term = wp_insert_term("Straps", "product_cat");
$strap = new WC_Product_Variable(); $strap->set_name("Rope strap"); $strap->set_category_ids([is_array($term) ? $term["term_id"] : get_term_by("name", "Straps", "product_cat")->term_id]);
$colour = new WC_Product_Attribute(); $colour->set_name("Colour"); $colour->set_options(["Red", "Blue"]); $colour->set_visible(true); $colour->set_variation(true); $strap->set_attributes([$colour]); $strapID = $strap->save();
$made = [];
foreach (["Red" => ["40", 5], "Blue" => ["45", 2]] as $name => [$price, $stock]) { $one = new WC_Product_Variation(); $one->set_parent_id($strapID); $one->set_attributes(["colour" => $name]); $one->set_regular_price($price); $one->set_manage_stock(true); $one->set_stock_quantity($stock); $made[] = $one->save(); }
$order = function (string $status) use ($made) { $order = wc_create_order(); $order->add_product(wc_get_product($made[0]), 1); $order->set_address(["first_name" => "Zelda", "last_name" => "Quill", "email" => "zelda@mail.example", "phone" => "06 39 98 77 11", "address_1" => "9 rue Cachée", "city" => "Lyon", "country" => "FR"], "billing"); $order->calculate_totals(); $order->update_status($status); return $order->get_id(); };
$orders = array_map($order, ["processing", "processing", "on-hold"]);
wc_update_product_stock($made[0], 5);
add_role("wispStock", "Stock", ["read" => true, "edit_products" => true, "edit_others_products" => true, "edit_published_products" => true, "publish_products" => true]);
if (!username_exists("stock")) { wp_insert_user(["user_login" => "stock", "user_pass" => "stock", "user_email" => "stock@shop.example", "role" => "wispStock"]); }
delete_option("wispExampleMail");
echo wp_json_encode(["strapID" => (string) $strapID, "red" => (string) $made[0], "blue" => (string) $made[1], "orders" => array_map("strval", $orders)]);`;

/** Checks the orders, the coupons, the new products, the variations and the sales on several products of a real shop. */
export async function checkChanges<Person>({ manager, check, php, signIn, staff }: ShopUnderTest<Person>): Promise<void> {
  const { strapID, red, blue, orders } = z.object({ strapID: z.string(), red: z.string(), blue: z.string(), orders: z.array(z.string()) }).parse(JSON.parse(await php(setUp)));
  const [first = "", second = "", unpaid = ""] = orders;
  const read = async (tool: string, args: object = {}, person = manager) => staff(person, "POST", `tools/${tool}`, { arguments: args });
  const ask = (tool: string, args: object, person = manager) => staff(person, "POST", "proposals", { tool, arguments: args });
  const propose = async (tool: string, args: object): Promise<Proposal> => proposalSchema.parse((await ask(tool, args)).body);
  const apply = async (proposal: Proposal, values: object = {}) => staff(manager, "POST", `proposals/${proposal.proposalID}/apply`, { values });
  const approve = async (tool: string, args: object, values: object = {}) => proposalSchema.parse((await apply(await propose(tool, args), values)).body);
  const undo = (proposal: Proposal) => staff(manager, "POST", `log/${proposal.entryID ?? ""}/undo`, {});
  const products = async (search = "") => productsSchema.parse((await read("readProducts", { search })).body).products;
  const variationsOf = async () => (await products("Rope")).find((product) => product.productID === strapID)?.variations ?? [];
  const variation = async (productID: string) => (await variationsOf()).find((entry) => entry.productID === productID);
  const coupon = async (code: string) => couponsSchema.parse((await read("readCoupons")).body).coupons.find((entry) => entry.code === code);
  const statusOf = (orderID: string) => php(`echo wc_get_order(${orderID})->get_status();`);
  const mails = async () => z.array(z.object({ to: z.string(), message: z.string() })).parse(JSON.parse(await php('echo wp_json_encode(get_option("wispExampleMail", []));')));

  check("a product with variations gives each one with its own ID, stock and price", (await variationsOf()).map((entry) => `${entry.variation} ${entry.stock} ${entry.regularPrice}`).join() === "Colour: Red 5 40,Colour: Blue 2 45", JSON.stringify(await variationsOf()));
  check("a search finds a category too", (await products("straps")).some((product) => product.productID === strapID));
  const counted = await approve("proposeStockChange", { productID: red, stock: 9, reason: "Count" });
  const dearer = await approve("proposePriceChange", { productID: red, price: 42 });
  const cheaper = await approve("proposeSale", { productID: red, salePrice: 30, ends: day(4) });
  const changed = await variation(red);
  check("stock, price and sale work on one variation, and leave the other alone", counted.title.includes("Rope strap (Red)") && changed?.stock === 9 && changed.regularPrice === "42" && changed.sale?.price === "30" && (await variation(blue))?.stock === 2 && (await variation(blue))?.sale === null, JSON.stringify([changed, dearer.summary, cheaper.summary]));
  await undo(cheaper);
  await undo(dearer);
  await undo(counted);
  check("undoing them gives the variation back as it was", JSON.stringify(await variation(red)) === JSON.stringify({ ...changed, stock: 5, regularPrice: "40", sale: null }), JSON.stringify(await variation(red)));
  const whole = await Promise.all([ask("proposeStockChange", { productID: strapID, stock: 3, reason: "Count" }), ask("proposePriceChange", { productID: strapID, price: 3 })]);
  check("the product itself points to its variations", whole.every((answer) => answer.status === 422 && JSON.stringify(answer.body).includes("Each variation of Rope strap")), JSON.stringify(whole[0]?.body));
  const kept = await php(String.raw`wp_set_current_user(1); require_once WC_ABSPATH . "includes/admin/wc-meta-box-functions.php"; require_once WC_ABSPATH . "includes/admin/class-wc-admin-meta-boxes.php"; require_once WC_ABSPATH . "includes/admin/meta-boxes/class-wc-meta-box-product-data.php"; ob_start(); Wisp\Embed\Edits::rememberVariation(0, [], get_post(${red})); preg_match("/value=\"([^\"]*)\"/", ob_get_clean(), $found); wc_get_product(${red})->set_regular_price("41"); $one = wc_get_product(${red}); $one->set_regular_price("41"); $one->save(); $_POST = ["variable_post_id" => [${red}], "variable_regular_price" => ["40"], "variable_sale_price" => ["33"], "variable_enabled" => ["on"], "variable_manage_stock" => ["on"], "variable_stock_status" => ["instock"], "attribute_colour" => ["Red"], "wispVariation" => [wp_slash(html_entity_decode($found[1]))]]; WC_Meta_Box_Product_Data::save_variations(${strapID}, get_post(${strapID})); $one = wc_get_product(${red}); echo $one->get_regular_price(), "|", $one->get_sale_price(); $one->set_regular_price("40"); $one->set_sale_price(""); $one->save(); global $wpdb; $wpdb->query("DELETE FROM {$wpdb->prefix}wispPrices WHERE productID = ${red}"); Wisp\Embed\Prices::record(${red});`);
  check("saving variations that were open before an approval keeps the approved price and what was typed", kept === "41|33", kept);

  const all = await products();
  const tripod = all.find((product) => product.name === "Corde 3 tripod")?.productID ?? "";
  const halden = all.find((product) => product.name === "Halden 35 mm f/1.4")?.productID ?? "";
  const onSale = async (productID: string) => (await products()).find((product) => product.productID === productID)?.sale?.price;
  await approve("proposeSale", { productID: halden, salePrice: 800 });
  const several = { productIDs: [strapID, tripod, halden], percentOff: 10, ends: day(4) };
  const list = await propose("proposeSales", several);
  const lines = list.fields.filter((field) => field.tick);
  check("one card lists each product and variation with its old and new price", lines.map((field) => `${field.label} ${String(field.before)} ${String(field.value)} ${String(field.tick)}`).join() === "Rope strap (Red) 40 36 in,Rope strap (Blue) 45 40.50 in,Corde 3 tripod 240 216 in" && list.note.includes("already cost less: Halden 35 mm f/1.4"), JSON.stringify([lines, list.note]));
  const deeper = await propose("proposeSales", { ...several, percentOff: 20 });
  check("a product whose regular price may not be crossed out starts left out, and the card says why", deeper.fields.find((field) => field.name === halden)?.tick === "out" && deeper.note.includes("€800.00 for Halden 35 mm f/1.4"), deeper.note);
  const none = await apply(list, { [red]: "", [blue]: "", [tripod]: "" });
  const sold = proposalSchema.parse((await apply(list, { [blue]: "" })).body);
  check("the lines that stay ticked go on sale, the others do not", none.status === 422 && sold.state === "applied" && (await variation(red))?.sale?.price === "36" && (await variation(blue))?.sale === null && (await onSale(tripod)) === "216" && !(sold.summary ?? "").includes("Blue"), sold.summary);
  check("a card on several products is out of date once one of them changed", proposalSchema.parse((await apply(deeper)).body).state === "stale");
  const back = await undo(sold);
  check("one undo ends the sale on all of them", back.status === 200 && (await variation(red))?.sale === null && (await onSale(tripod)) === undefined);
  const next = await approve("proposeSales", { productIDs: [red, tripod], percentOff: 10 });
  await php(`$one = wc_get_product(${tripod}); $one->set_sale_price("200"); $one->save();`);
  check("and it is refused once one of them changed since", (await undo(next)).status === 422 && (await variation(red))?.sale?.price === "36" && (await onSale(tripod)) === "200");

  await php('delete_option("wispExampleMail");');
  const facts = JSON.stringify([(await read("readSales", { state: "toShip" })).body, (await read("readOrder", { orderID: first })).body]);
  const buyer = /Zelda|Quill|mail\.example|Cachée|06 39/;
  check("the Assistant reads the orders, never the buyer", facts.includes(`"orderID":"${first}"`) && facts.includes("Rope strap") && facts.includes('"delivery"') && !buyer.test(facts), facts.slice(0, 300));
  const ship = await propose("shipOrder", { orderID: first });
  check("the card to ship shows the person who receives it, and the title and the note do not", ship.about.some((line) => line.value.includes("Zelda Quill")) && ship.about.some((line) => line.value === "zelda@mail.example") && !buyer.test(ship.title + ship.note) && ship.note.includes("e-mail"), ship.note);
  const shipped = await Promise.all([apply(ship), apply(ship), apply(ship)]);
  const told = await mails();
  const summary = proposalSchema.parse((await staff(manager, "GET", `proposals/${ship.proposalID}`)).body);
  check("three approvals at once ship it once, with one e-mail", shipped.every((answer) => answer.status === 200) && (await statusOf(first)) === "completed" && told.length === 1 && told[0]?.to === "zelda@mail.example" && (summary.summary ?? "").endsWith("The buyer was sent an e-mail") && !buyer.test(summary.summary ?? "") && summary.undoable === false, JSON.stringify([told.length, summary.summary]));
  const refusals = await Promise.all([ask("shipOrder", { orderID: first }), ask("shipOrder", { orderID: unpaid }), ask("holdOrder", { orderID: unpaid }), ask("shipOrder", { orderID: tripod })]);
  check("an order that left, waits for a payment or is no order cannot be shipped", refusals.every((answer) => answer.status === 422) && JSON.stringify(refusals[1]?.body).includes("waits for a payment"), JSON.stringify(refusals.map((answer) => answer.body)));
  const late = await propose("shipOrder", { orderID: second });
  const held = await approve("holdOrder", { orderID: second });
  const wasHeld = await statusOf(second);
  const stale = proposalSchema.parse((await apply(late)).body).state;
  check("an order goes on hold and back, and the buyer hears nothing", held.undoable === true && wasHeld === "on-hold" && stale === "stale" && (await undo(held)).status === 200 && (await statusOf(second)) === "processing" && (await mails()).length === 1, JSON.stringify([wasHeld, stale]));
  const note = await approve("draftOrderNote", { orderID: second, message: "Your strap leaves on Monday." });
  const written = await mails();
  check("a note to the buyer leaves once by e-mail and stays on the order", note.undoable === false && written.length === 2 && (written[1]?.message ?? "").includes("leaves on Monday") && (await php(`echo wc_get_order(${second})->get_customer_order_notes()[0]->comment_content;`)) === "Your strap leaves on Monday.", JSON.stringify([note.summary, written.length]));
  await php(`update_option("woocommerce_customer_completed_order_settings", ["enabled" => "no"]);`);
  const silent = await propose("shipOrder", { orderID: second });
  const gone = proposalSchema.parse((await apply(silent)).body);
  check("when the shop turned the e-mail off, the card and the log say it", silent.note.includes("tell the buyer yourself") && (gone.summary ?? "").includes("No e-mail left") && (await mails()).length === 2, `${silent.note} ${gone.summary ?? ""}`);
  await php('delete_option("woocommerce_customer_completed_order_settings");');

  const generous = await propose("proposeCoupon", { code: "HALF", percentOff: 50 });
  const free = await propose("proposeCoupon", { code: "TENNER", amountOff: 10 });
  check("a generous coupon says so on its card", generous.usual?.most === 30 && generous.note.includes("50% is far above") && generous.note.includes("no end and no limit") && free.note.includes("an order of €10.00 or less costs nothing"), free.note);
  const spring = await approve("proposeCoupon", { code: "Spring10", percentOff: 10, ends: day(5), minimum: 50, uses: 100, productIDs: [tripod] });
  const made = await coupon("spring10");
  check("a coupon works at once, with its limits", spring.state === "applied" && made?.works === true && made.discount === "10%" && Number(made.minimum) === 50 && made.usesAllowed === 100 && made.ends === day(5), JSON.stringify(made));
  check("a code is given once", (await ask("proposeCoupon", { code: "SPRING10", percentOff: 5 })).status === 422 && (await ask("proposeCoupon", { code: "OTHER" })).status === 422 && (await ask("proposeCoupon", { code: "PAST", percentOff: 5, ends: "2020-01-01" })).status === 422);
  const ended = await approve("endCoupon", { couponID: made?.couponID });
  const wasOver = (await coupon("spring10"))?.works === false;
  await undo(ended);
  check("ending a coupon stops it, and undoing brings it back until the same day", wasOver && (await coupon("spring10"))?.works === true && (await coupon("spring10"))?.ends === day(5));
  await php(`update_post_meta(${made?.couponID ?? 0}, "usage_count", 1); clean_post_cache(${made?.couponID ?? 0});`);
  const other = await approve("proposeCoupon", { code: "ONCE", amountOff: 5, minimum: 40, uses: 1, usesPerPerson: 1 });
  check("a coupon can be used once by each buyer", (await coupon("once"))?.usesPerPerson === 1 && (await coupon("spring10"))?.usesPerPerson === 0);
  check("undoing removes a coupon that nobody used, and leaves one that was used", (await undo(spring)).status === 422 && (await undo(other)).status === 200 && (await coupon("once")) === undefined && (await coupon("spring10")) !== undefined);

  const draft = await approve("proposeNewProduct", { name: "Wrist strap", price: 19.9, description: "Braided rope.", category: "straps", stock: 12 });
  const created = (await products("Wrist strap"))[0];
  check("a new product is a draft with its price, category and stock", created?.published === false && created.regularPrice === "19.90" && created.stock === 12 && created.categories.join() === "Straps", JSON.stringify(created));
  const twin = await propose("proposeNewProduct", { name: "Wrist strap", price: 5, category: "Hats" });
  check("the card warns of a name that exists and a category that does not", twin.note.includes("already in the shop") && twin.note.includes("none named “Hats”"), twin.note);
  await php(`$one = wc_get_product(${created?.productID ?? 0}); $one->set_short_description("Typed by hand"); $one->save();`);
  const refused = await undo(draft);
  await php(`$one = wc_get_product(${created?.productID ?? 0}); $one->set_short_description(""); $one->save();`);
  check("undoing puts it in the trash, unless somebody changed it", refused.status === 422 && (await undo(draft)).status === 200 && (await php(`echo get_post_status(${created?.productID ?? 0});`)) === "trash");

  const clerk = await signIn("stock");
  const closed = await Promise.all([read("readOrder", { orderID: first }, clerk), read("readSales", {}, clerk), read("readCoupons", {}, clerk), ask("shipOrder", { orderID: second }, clerk), ask("draftOrderNote", { orderID: second, message: "Hello there." }, clerk), ask("proposeCoupon", { code: "MINE", percentOff: 5 }, clerk), staff(clerk, "GET", `proposals/${ship.proposalID}`), staff(clerk, "POST", `log/${spring.entryID ?? ""}/undo`, {})]);
  const own = await ask("proposeStockChange", { productID: red, stock: 1 }, clerk);
  check("who may only edit products reads and changes no order and no coupon", closed.every((answer) => answer.status === 403) && own.status === 200, JSON.stringify([closed.map((answer) => answer.status), own.body]));
  await php(`global $wpdb; foreach ([${strapID}, ${created?.productID ?? 0}] as $productID) { wc_get_product($productID)->delete(true); } foreach ([${orders.join()}] as $orderID) { wc_get_order($orderID)->delete(true); } $code = wc_get_coupon_id_by_code("spring10"); wp_delete_post($code, true); foreach ([${tripod}, ${halden}] as $productID) { $one = wc_get_product($productID); $one->set_sale_price(""); $one->set_date_on_sale_to(null); $one->save(); $wpdb->query("DELETE FROM {$wpdb->prefix}wispPrices WHERE productID = $productID"); Wisp\\Embed\\Prices::record($productID); } require_once ABSPATH . "wp-admin/includes/user.php"; wp_delete_user(get_user_by("login", "stock")->ID); remove_role("wispStock");`);
}
