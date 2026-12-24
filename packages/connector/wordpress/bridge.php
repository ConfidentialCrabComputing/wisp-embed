<?php

/*
 * Local example only. F/8 Supply (http://localhost:4511) is a second back
 * office and a second site on this same shop: it reads the shop here, and
 * writes the changes that its staff approved. WooCommerce keeps the truth.
 * Each write names the values it was made from, and is refused when the shop
 * changed in between. The key is no secret: the shop listens on this machine only.
 */

use Wisp\Embed\Prices;
use Wisp\Embed\Refusal;
use Wisp\Embed\Sale;
use Wisp\Embed\Shop;
use Wisp\Embed\Store;
use Wisp\Embed\Visitors;

const WISP_BRIDGE_KEY = 'local-example';
const WISP_CATALOGUE = '4';
const WISP_SEED_BUYERS = ['Claire Bonnet', 'Julien Morel', 'Sara Kessler', 'Paul Durand', 'Mina Okafor', 'Hugo Lefèvre', 'Théo Vidal', 'Nora Amrani', 'Ines Prat', 'Lucas Weber', 'Emma Rossi', 'Yanis Haddad'];
/** Where each of these buyers lives, in the same order. */
const WISP_SEED_HOMES = [
    ['address_1' => '14 rue des Lilas', 'postcode' => '69003', 'city' => 'Lyon'],
    ['address_1' => '8 quai de la Fosse', 'postcode' => '44000', 'city' => 'Nantes'],
    ['address_1' => '27 rue Oberkampf', 'postcode' => '75011', 'city' => 'Paris'],
    ['address_1' => '3 place du Capitole', 'postcode' => '31000', 'city' => 'Toulouse'],
    ['address_1' => '52 cours Lafayette', 'postcode' => '69006', 'city' => 'Lyon'],
    ['address_1' => '11 rue Sainte-Catherine', 'postcode' => '33000', 'city' => 'Bordeaux'],
    ['address_1' => '6 rue de la Soif', 'postcode' => '35000', 'city' => 'Rennes'],
    ['address_1' => '19 boulevard Longchamp', 'postcode' => '13001', 'city' => 'Marseille'],
    ['address_1' => '41 rue Nationale', 'postcode' => '59800', 'city' => 'Lille'],
    ['address_1' => '2 rue du Vieux-Marché-aux-Vins', 'postcode' => '67000', 'city' => 'Strasbourg'],
    ['address_1' => '33 avenue Jean-Médecin', 'postcode' => '06000', 'city' => 'Nice'],
    ['address_1' => '17 rue de la Loge', 'postcode' => '34000', 'city' => 'Montpellier'],
];
const WISP_ORDER_STATES = ['processing' => 'toShip', 'on-hold' => 'onHold', 'completed' => 'shipped'];
const WISP_SHELVES = ['lenses' => 'Lenses', 'cameras' => 'Cameras', 'accessories' => 'Accessories'];

function wispPlain(string $html): string
{
    return trim(html_entity_decode(wp_strip_all_tags(strip_shortcodes($html)), ENT_QUOTES, 'UTF-8'));
}

/** @return array<string, WC_Product> Every product by the ID that F/8 Supply gives it. */
function wispProducts(): array
{
    $found = [];
    foreach (wc_get_products(['limit' => 300, 'status' => ['publish', 'draft', 'private', 'pending'], 'orderby' => 'ID', 'order' => 'ASC']) as $product) {
        $key = (string) $product->get_meta('wispKey');
        if ($key === '') {
            $key = "{$product->get_slug()}-{$product->get_id()}";
            update_post_meta($product->get_id(), 'wispKey', $key);
        }
        $found[$key] = $product;
    }
    return $found;
}

/** The mounts between which a buyer of this lens must choose. The workshop fits it before shipping, so they share one stock. */
function wispMounts(WC_Product $product): array
{
    $shelves = wp_get_post_terms($product->get_id(), 'product_cat', ['fields' => 'slugs']);
    $named = (string) $product->get_attribute('Mount');
    if (!in_array('lenses', $shelves, true) || $named === '' || str_contains($named, 'M42')) {
        return [];
    }
    return array_map('trim', explode(',', $named));
}

function wispSaleOf(WC_Product $product): array
{
    ['regular' => $regular, 'sale' => $sale, 'starts' => $starts, 'ends' => $ends] = Sale::of($product);
    $amount = null;
    if ($sale !== '') {
        $amount = (float) $sale;
    }
    return ['regular' => (float) $regular, 'sale' => $amount, 'starts' => Sale::day($starts), 'ends' => Sale::day($ends)];
}

/** What both back offices may change on a product. */
function wispSynced(WC_Product $product): array
{
    $stock = (int) $product->is_in_stock();
    if ($product->managing_stock() && $product->is_in_stock()) {
        $stock = max(0, (int) $product->get_stock_quantity());
    }
    return ['stock' => $stock, ...wispSaleOf($product), 'published' => $product->get_status() === 'publish' && $product->get_price() !== '', 'description' => wispPlain($product->get_description('edit'))];
}

function wispProduct(string $key, WC_Product $product, array $sold): array
{
    $shelves = array_intersect(wp_get_post_terms($product->get_id(), 'product_cat', ['fields' => 'slugs']), array_keys(WISP_SHELVES));
    $specs = [];
    foreach ($product->get_attributes() as $attribute) {
        if ($attribute instanceof WC_Product_Attribute) {
            $specs[] = wc_attribute_label($attribute->get_name()) . ': ' . $product->get_attribute($attribute->get_name());
        }
    }
    $lowest = Prices::lowest($product);
    return [
        'productID' => $key,
        'name' => $product->get_name(),
        'short' => wispPlain($product->get_short_description()),
        'shelf' => array_values($shelves)[0] ?? 'accessories',
        'specs' => $specs,
        'counted' => $product->managing_stock(),
        'lowest' => $lowest['price'],
        'lowestSince' => $lowest['knownSince'],
        'sold' => (int) ($sold[$product->get_id()] ?? 0),
        'hidden' => $product->get_status() === 'publish' && !Shop::onSite($product),
        'images' => array_map(fn ($imageID) => ['address' => (string) wp_get_attachment_image_url((int) $imageID, 'large'), 'text' => (string) get_post_meta((int) $imageID, '_wp_attachment_image_alt', true)], array_values(array_filter([$product->get_image_id(), ...$product->get_gallery_image_ids()], fn ($imageID) => wp_attachment_is_image((int) $imageID)))),
        'changedBy' => (string) (get_userdata((int) get_post_meta($product->get_id(), '_edit_last', true))->display_name ?? 'WooCommerce'),
        ...wispSynced($product),
    ];
}

/** Who receives an order and where: its delivery address, or the address of the buyer when that is all there is. */
function wispReceiver(WC_Order $order): array
{
    $address = $order->get_address('shipping');
    if (trim("{$address['address_1']}{$address['city']}") === '') {
        $address = $order->get_address('billing');
    }
    $country = WC()->countries->get_countries()[$address['country']] ?? '';
    $region = WC()->countries->get_states($address['country'])[$address['state']] ?? $address['state'];
    return ['customer' => trim("{$address['first_name']} {$address['last_name']}"), 'address' => implode(', ', array_filter([$address['company'], $address['address_1'], $address['address_2'], trim("{$address['postcode']} {$address['city']}"), $region, $country]))];
}

/** What a person reads about an order before shipping it. */
function wispFacts(WC_Order $order): array
{
    return ['title' => wispLines($order), 'total' => (float) $order->get_total(), ...wispReceiver($order)];
}

function wispLines(WC_Order $order): string
{
    return implode(', ', array_map(function ($item): string {
        $mount = (string) $item->get_meta('Mount');
        if ($mount !== '') {
            $mount = " ($mount)";
        }
        return "{$item->get_quantity()} × {$item->get_name()}$mount";
    }, array_values($order->get_items())));
}

/** Every order that still needs something, and the latest shipped ones. */
function wispSales(): array
{
    $find = fn (array $states, int $limit) => wc_get_orders(['limit' => $limit, 'type' => 'shop_order', 'status' => $states, 'orderby' => 'date', 'order' => 'DESC']);
    $found = [];
    foreach ([...$find(['processing', 'on-hold'], -1), ...$find(['completed'], 200)] as $order) {
        $saleID = (string) $order->get_meta('wispSaleID');
        if ($saleID === '') {
            $saleID = "order-{$order->get_id()}";
        }
        $found[] = ['saleID' => $saleID, 'reference' => "#{$order->get_order_number()}", ...wispFacts($order), 'contact' => $order->get_billing_email(), 'at' => $order->get_date_created()->date('Y-m-d'), 'state' => WISP_ORDER_STATES[$order->get_status()]];
    }
    return $found;
}

function wispOrderOf(string $saleID): WC_Order
{
    $found = wc_get_orders(['limit' => 1, 'meta_key' => 'wispSaleID', 'meta_value' => $saleID])[0] ?? wc_get_order((int) str_replace('order-', '', $saleID));
    if (!$found) {
        throw new DomainException('order');
    }
    return $found;
}

function wispShop(): array
{
    global $wpdb;
    $since = gmdate('Y-m-d H:i:s', time() - 30 * DAY_IN_SECONDS);
    $sold = array_column($wpdb->get_results($wpdb->prepare("SELECT product_id, SUM(product_qty) AS sold FROM {$wpdb->prefix}wc_order_product_lookup WHERE date_created >= %s GROUP BY product_id", $since), ARRAY_A), 'sold', 'product_id');
    $products = wispProducts();
    $keys = array_map(fn (WC_Product $product) => $product->get_id(), $products);
    $named = fn (array $rows) => array_values(array_filter(array_map(fn (array $row) => [...$row, 'productID' => array_search((int) $row['productID'], $keys, true)], $rows), fn (array $row) => $row['productID'] !== false));
    return [
        'linked' => get_option('wispCatalogue') === WISP_CATALOGUE,
        'products' => array_map(fn (string $key, WC_Product $product) => wispProduct($key, $product, $sold), array_keys($products), $products),
        'requests' => $named($wpdb->get_results('SELECT requestID, productID, contact, choice, DATE(createdAt) AS at FROM ' . Store::table('wispRequests') . " WHERE state = 'open' ORDER BY createdAt DESC", ARRAY_A)),
        'messages' => $named(array_map(fn (array $row) => [...$row, 'recipients' => (int) $row['recipients'], 'price' => (float) $row['price']], $wpdb->get_results('SELECT messageID, productID, body, recipients, price, kind FROM ' . Store::table('wispMessages') . " WHERE state = 'draft' ORDER BY createdAt DESC", ARRAY_A))),
        'calls' => array_map(fn (array $call) => [...$call, 'product' => get_the_title((int) $call['productID'])], Visitors::calls()),
        'sales' => wispSales(),
        'operations' => array_values((array) get_option('wispOperations', [])),
        'deliveries' => array_values((array) get_option('wispDeliveries', [])),
    ];
}

function wispLocked(int $productID): WC_Product
{
    global $wpdb;
    $wpdb->get_results($wpdb->prepare("SELECT ID FROM $wpdb->posts WHERE ID = %d FOR UPDATE", $productID));
    $wpdb->get_results($wpdb->prepare("SELECT meta_id FROM $wpdb->postmeta WHERE post_id = %d FOR UPDATE", $productID));
    clean_post_cache($productID);
    return wc_get_product($productID);
}

function wispMoment(?string $day, string $time): ?string
{
    if ($day === null) {
        return null;
    }
    return "$day $time";
}

function wispChange(WC_Product $product, array $before, array $after): void
{
    $current = wispSynced($product);
    foreach ($before as $name => $value) {
        $same = $current[$name] === $value;
        if (is_numeric($value) && is_numeric($current[$name])) {
            $same = (float) $current[$name] === (float) $value;
        }
        if (!$same) {
            throw new DomainException($name);
        }
    }
    if (array_intersect(array_keys($after), ['regular', 'sale', 'starts', 'ends'])) {
        $next = [...$current, ...$after];
        $sale = '';
        if ($next['sale'] !== null) {
            $sale = (string) $next['sale'];
        }
        Sale::put($product, ['regular' => (string) $next['regular'], 'sale' => $sale, 'starts' => wispMoment($next['starts'], '00:00:00'), 'ends' => wispMoment($next['ends'], '23:59:59')]);
    }
    if (isset($after['stock'])) {
        wc_update_product_stock($product, $after['stock'], 'set');
    }
    if (isset($after['description'])) {
        $product->set_description($after['description']);
        $product->save();
    }
    if (isset($after['published'])) {
        $status = 'draft';
        if ($after['published']) {
            $status = 'publish';
        }
        $product->set_status($status);
        $product->save();
    }
}

function wispAsk(array $request, array $products): void
{
    global $wpdb;
    $product = $products[$request['productID']] ?? null;
    if ($product) {
        $openKey = hash('sha256', $product->get_id() . '|' . strtolower($request['contact']));
        $wpdb->query($wpdb->prepare('INSERT IGNORE INTO ' . Store::table('wispRequests') . " (requestID, productID, contact, digest, openKey, state, createdAt, choice) VALUES (%s, %d, %s, %s, %s, 'open', %s, %s)", $request['requestID'], $product->get_id(), $request['contact'], hash('sha256', $openKey), $openKey, Store::now(), $request['choice']));
    }
}

function wispOrder(array $sale, array $products): void
{
    if (wc_get_orders(['limit' => 1, 'meta_key' => 'wispSaleID', 'meta_value' => $sale['saleID']])) {
        return;
    }
    $order = wc_create_order();
    foreach ($sale['lines'] as ['productID' => $key, 'mount' => $mount, 'quantity' => $quantity, 'price' => $price]) {
        $product = wispLocked($products[$key]->get_id());
        if (!$product->is_in_stock() || ($product->managing_stock() && $product->get_stock_quantity() < $quantity)) {
            throw new DomainException('stock');
        }
        if (!$sale['late'] && (!Shop::onSite($product) || round((float) $product->get_price() - $price, 2) !== 0.0)) {
            throw new DomainException('price');
        }
        $itemID = $order->add_product($product, $quantity, ['subtotal' => $price * $quantity, 'total' => $price * $quantity]);
        if ($mount !== '' && count(wispMounts($product)) > 1) {
            wc_add_order_item_meta($itemID, 'Mount', $mount);
        }
    }
    $names = explode(' ', $sale['customer'], 2);
    $order->set_address(['first_name' => $names[0], 'last_name' => $names[1] ?? '', 'email' => $sale['contact'], 'address_1' => $sale['address'], 'country' => 'FR'], 'billing');
    if ($sale['delivery'] > 0) {
        $cost = $sale['delivery'];
        $delivery = new WC_Order_Item_Shipping();
        $delivery->set_method_title('Delivery in France');
        $delivery->set_total((string) $cost);
        $order->add_item($delivery);
    }
    $order->update_meta_data('wispSaleID', $sale['saleID']);
    $order->set_created_via('F/8 Supply site');
    $order->set_payment_method('cod');
    $order->set_payment_method_title('Pay on delivery');
    if ($sale['late']) {
        foreach (['new_order', 'customer_processing_order'] as $mail) {
            add_filter("woocommerce_email_enabled_$mail", '__return_false');
        }
    }
    $order->calculate_totals();
    if (round((float) $order->get_total() - $sale['total'], 2) !== 0.0) {
        throw new DomainException('total');
    }
    $order->update_status('processing', 'Ordered on the F/8 Supply site.');
    \Automattic\WooCommerce\Admin\API\Reports\Products\DataStore::sync_order_products($order->get_id());
}

/** Keeps the latest entries of a list of the example. */
function wispKeep(string $option, mixed $entry): void
{
    update_option($option, array_slice([...(array) get_option($option, []), $entry], -40), false);
}

function wispWrite(array $body): void
{
    global $wpdb;
    wispKeep('wispOperations', $body['operationID']);
    $products = wispProducts();
    foreach ($body['products'] as ['productID' => $key, 'before' => $before, 'after' => $after]) {
        wispChange(wispLocked($products[$key]->get_id()), $before, $after);
    }
    foreach ($body['requests'] as $request) {
        wispAsk($request, $products);
    }
    foreach ($body['drafts'] as $draft) {
        Store::must($wpdb->insert(Store::table('wispMessages'), ['messageID' => $draft['messageID'], 'productID' => $products[$draft['productID']]->get_id(), 'body' => $draft['body'], 'recipients' => $draft['recipients'], 'price' => $draft['price'], 'kind' => $draft['kind'], 'state' => 'draft', 'createdAt' => Store::now()]));
    }
    foreach ($body['droppedDrafts'] as $messageID) {
        $wpdb->delete(Store::table('wispMessages'), ['messageID' => $messageID, 'state' => 'draft']);
    }
    foreach ($body['orders'] as $sale) {
        wispOrder($sale, $products);
    }
    foreach ($body['onOrder'] as ['productID' => $key, 'orders' => $orders]) {
        update_post_meta($products[$key]->get_id(), 'wispOnOrder', wp_slash((string) wp_json_encode($orders)));
    }
    foreach ($body['called'] as $requestID) {
        Visitors::called($requestID);
    }
    foreach ($body['shipped'] as $seen) {
        $order = wispOrderOf($seen['saleID']);
        $facts = ['saleID' => $seen['saleID'], ...wispFacts($order)];
        if ($order->get_status() !== 'processing' || $facts != $seen) {
            throw new DomainException('order');
        }
        $order->update_status('completed');
    }
    if ($body['title'] !== '') {
        Store::must($wpdb->insert(Store::table('wispLog'), ['entryID' => wp_generate_uuid4(), 'createdAt' => Store::now(), 'staffName' => "{$body['author']}, F/8 back office", 'tool' => 'bridge', 'title' => $body['title'], 'changes' => '[]', 'inverse' => null, 'undone' => 0]));
    }
}

function wispPhoto(string $name, string $alt): int
{
    require_once ABSPATH . 'wp-admin/includes/image.php';
    require_once ABSPATH . 'wp-admin/includes/file.php';
    require_once ABSPATH . 'wp-admin/includes/media.php';
    $copy = wp_tempnam($name);
    copy("/example/photos/$name.jpg", $copy);
    $imageID = media_handle_sideload(['name' => "$name.jpg", 'tmp_name' => $copy], 0, $alt);
    update_post_meta($imageID, '_wp_attachment_image_alt', $alt);
    return $imageID;
}

/** Past sales of one product, spread over the month and over several buyers, one or two pieces each. */
function wispPastOrders(WC_Product $product, int $sold, int $shift): void
{
    for ($turn = 0, $left = $sold; $left > 0; $turn += 1) {
        $quantity = min($left, 1 + (int) ($turn % 4 === 3));
        $left -= $quantity;
        $buyer = WISP_SEED_BUYERS[($shift * 5 + $turn) % count(WISP_SEED_BUYERS)];
        [$first, $last] = explode(' ', $buyer, 2);
        $mounts = wispMounts($product);
        $order = wc_create_order();
        $itemID = $order->add_product($product, $quantity);
        if (count($mounts) > 1) {
            wc_add_order_item_meta($itemID, 'Mount', $mounts[$turn % count($mounts)]);
        }
        $order->set_address(['first_name' => $first, 'last_name' => $last, 'email' => sanitize_title($first) . '.' . sanitize_title($last) . '@mail.example', ...WISP_SEED_HOMES[array_search($buyer, WISP_SEED_BUYERS, true)], 'country' => 'FR'], 'billing');
        $order->update_meta_data('wispSeed', '1');
        $order->calculate_totals();
        $when = time() - (1 + ($shift * 3 + $turn * 4) % 28) * DAY_IN_SECONDS;
        $order->set_date_created($when);
        $order->update_status('completed');
        $order->set_date_completed($when);
        $order->save();
        \Automattic\WooCommerce\Admin\API\Reports\Products\DataStore::sync_order_products($order->get_id());
    }
}

/** Puts the catalogue of F/8 Supply in the shop, without an e-mail for its example orders. A product that is there keeps its price and its stock, unless the example starts over. */
function wispCatalogue(array $body): void
{
    global $wpdb;
    add_filter('pre_wp_mail', '__return_true');
    $first = !get_option('wispCatalogue');
    $known = get_option('wispCatalogue') === WISP_CATALOGUE;
    if (!$known) {
        foreach (wc_get_orders(['limit' => -1, 'type' => 'shop_order', 'status' => array_keys(wc_get_order_statuses())]) as $order) {
            if ($order->get_meta('wispSeed') || $order->get_billing_email() === 'buyer@mail.example') {
                $order->delete(true);
            }
        }
    }
    if ($first) {
        update_option('blogname', 'F/8 Supply');
        update_option('blogdescription', 'Prime lenses and light cameras');
    }
    if ($body['reset']) {
        foreach (wc_get_orders(['limit' => -1, 'type' => 'shop_order', 'status' => array_keys(wc_get_order_statuses())]) as $order) {
            if (!$order->get_meta('wispSeed')) {
                wc_maybe_increase_stock_levels($order->get_id());
                $order->delete(true);
            }
        }
    }
    $products = wispProducts();
    $byName = [];
    foreach ($products as $product) {
        $byName[str_replace(' body', '', $product->get_name())] = $product;
    }
    foreach (WISP_SHELVES as $slug => $name) {
        term_exists($slug, 'product_cat') || wp_insert_term($name, 'product_cat', ['slug' => $slug]);
    }
    foreach ($body['products'] as $index => $item) {
        $product = $products[$item['productID']] ?? $byName[$item['name']] ?? new WC_Product_Simple();
        $isNew = !$product->get_id();
        if ($first || $isNew) {
            $product->set_name($item['name']);
            $product->set_short_description($item['short']);
            $product->set_description($item['description']);
            $product->set_category_ids([get_term_by('slug', $item['shelf'], 'product_cat')->term_id]);
            $product->set_attributes(array_map(function (string $spec): WC_Product_Attribute {
                [$name, $value] = explode(': ', $spec, 2);
                $attribute = new WC_Product_Attribute();
                $attribute->set_name($name);
                $attribute->set_options([$value]);
                $attribute->set_visible(true);
                return $attribute;
            }, $item['specs']));
            $product->update_meta_data('wispKey', $item['productID']);
            $product->get_image_id() || $product->set_image_id(wispPhoto($item['picture'], $item['alt']));
        }
        if (!$product->get_gallery_image_ids()) {
            $product->set_gallery_image_ids(array_map(fn (string $picture) => wispPhoto($picture, $item['name']), $item['gallery']));
        }
        if ($isNew || $body['reset']) {
            $sale = '';
            if ($item['sale'] !== null) {
                $sale = (string) $item['sale'];
            }
            $product->set_manage_stock(true);
            $product->set_stock_quantity($item['stock']);
            $product->set_status('publish');
            $product->set_description($item['description']);
            Sale::put($product, ['regular' => (string) $item['regular'], 'sale' => $sale, 'starts' => null, 'ends' => null]);
        }
        $product->save();
        if ($isNew || !$known) {
            $stock = $product->get_stock_quantity();
            wispPastOrders($product, $item['sold'], $index);
            $product = wc_get_product($product->get_id());
            $product->set_stock_quantity($stock);
            $product->save();
        }
        update_post_meta($product->get_id(), 'wispOnOrder', wp_slash((string) wp_json_encode($item['onOrder'])));
    }
    if ($body['reset']) {
        delete_option('wispDeliveries');
        foreach (['wispRequests', 'wispMessages', 'wispPrices', 'wispProposals', 'wispLog'] as $table) {
            $wpdb->query('DELETE FROM ' . Store::table($table));
        }
        Prices::start();
    }
    if ($first || $body['reset']) {
        $products = wispProducts();
        foreach ($body['requests'] as $request) {
            wispAsk($request, $products);
        }
    }
    update_option('wispCatalogue', WISP_CATALOGUE);
}

function wispBridge(string $method, string $path, callable $work): void
{
    register_rest_route('wispBridge/v1', $path, [
        'methods' => $method,
        'permission_callback' => fn (WP_REST_Request $request) => hash_equals(WISP_BRIDGE_KEY, (string) $request->get_header('x-wisp-bridge')),
        'callback' => function (WP_REST_Request $request) use ($work): WP_REST_Response {
            try {
                $work((array) $request->get_json_params());
                return new WP_REST_Response(wispShop());
            } catch (DomainException $error) {
                return new WP_REST_Response(['changed' => $error->getMessage()], 409);
            }
        },
    ]);
}

add_action('rest_api_init', function (): void {
    if (!class_exists(Store::class) || !class_exists('WooCommerce')) {
        return;
    }
    wispBridge('GET', '/shop', fn () => null);
    wispBridge('POST', '/catalogue', 'wispCatalogue');
    wispBridge('POST', '/changes', function (array $body): void {
        Store::together(fn () => wispWrite($body));
        foreach ($body['sent'] as $messageID) {
            try {
                $message = Store::row('wispMessages', 'messageID', $messageID);
                $result = Visitors::send($messageID);
                wispKeep('wispDeliveries', ['deliveryID' => $messageID, 'product' => get_the_title((int) $message['productID']), 'body' => $message['body'], 'sent' => $result['sent'], 'failed' => $result['failed'], 'toCall' => count($result['toCall'])]);
            } catch (Refusal $refusal) {
                throw new DomainException($refusal->getMessage());
            }
        }
    });
});

/* F/8 Supply knows its suppliers, so this shop learns from it what is on its way. */
add_filter('wisp_embed_choices', fn (array $choices, WC_Product $product): array => wispMounts($product), 10, 2);
add_filter('wisp_embed_expected', function (string $day, WC_Product $product): string {
    $onWay = json_decode((string) $product->get_meta('wispOnOrder'), true)[0]['expected'] ?? '';
    if ($onWay === '') {
        return $day;
    }
    return wp_date('j F', strtotime($onWay));
}, 10, 2);
add_filter('wisp_embed_product_facts', function (array $facts, WC_Product $product): array {
    $onOrder = json_decode((string) $product->get_meta('wispOnOrder'), true);
    if ($onOrder) {
        $facts['onOrder'] = $onOrder;
    }
    return $facts;
}, 10, 2);
add_filter('woocommerce_get_availability_text', function (string $text, WC_Product $product): string {
    $day = (string) apply_filters('wisp_embed_expected', '', $product);
    if ($product->is_in_stock() || $day === '') {
        return $text;
    }
    return "Out of stock, back around $day";
}, 10, 2);

/* Paid delivery goes once the basket reaches the amount of free delivery, as the delivery page says. */
add_filter('woocommerce_package_rates', function (array $rates): array {
    $free = array_filter($rates, fn ($rate) => $rate->get_method_id() === 'free_shipping');
    if ($free) {
        return $free;
    }
    return $rates;
});

/* On this site too, a lens is bought in one mount. */
add_action('woocommerce_before_add_to_cart_button', function (): void {
    global $product;
    $mounts = wispMounts($product);
    if (count($mounts) < 2) {
        return;
    }
    echo '<fieldset style="border:0;margin:0 0 1em;padding:0"><legend>Your camera’s mount</legend>';
    foreach ($mounts as $mount) {
        echo '<label style="margin-right:1em"><input type="radio" name="wispMount" value="' . esc_attr($mount) . '" required> ' . esc_html($mount) . '</label>';
    }
    echo '</fieldset>';
});
add_filter('woocommerce_add_to_cart_validation', function (bool $passed, int $productID): bool {
    $mounts = wispMounts(wc_get_product($productID));
    $chosen = sanitize_text_field(wp_unslash($_REQUEST['wispMount'] ?? $_REQUEST['wispChoice'] ?? ''));
    if (count($mounts) > 1 && !in_array($chosen, $mounts, true)) {
        wc_add_notice('Choose the mount of your camera first.', 'error');
        return false;
    }
    return $passed;
}, 10, 2);
add_filter('woocommerce_add_cart_item_data', function (array $data): array {
    $chosen = sanitize_text_field(wp_unslash($_REQUEST['wispMount'] ?? $_REQUEST['wispChoice'] ?? ''));
    if ($chosen !== '') {
        $data['wispMount'] = $chosen;
    }
    return $data;
});
add_filter('woocommerce_get_item_data', function (array $shown, array $item): array {
    if (isset($item['wispMount'])) {
        $shown[] = ['key' => 'Mount', 'value' => $item['wispMount']];
    }
    return $shown;
}, 10, 2);
add_action('woocommerce_checkout_create_order_line_item', function ($item, string $key, array $values): void {
    if (isset($values['wispMount'])) {
        $item->add_meta_data('Mount', $values['wispMount']);
    }
}, 10, 3);
foreach (['woocommerce_product_add_to_cart_url' => 'link', 'woocommerce_product_add_to_cart_text' => 'text'] as $hook => $what) {
    add_filter($hook, function (string $given, WC_Product $product) use ($what): string {
        if (count(wispMounts($product)) < 2 || !$product->is_in_stock()) {
            return $given;
        }
        return ['link' => $product->get_permalink(), 'text' => 'Choose the mount'][$what];
    }, 10, 2);
}
add_filter('woocommerce_product_supports', function (bool $supports, string $feature, WC_Product $product): bool {
    if ($feature === 'ajax_add_to_cart' && count(wispMounts($product)) > 1) {
        return false;
    }
    return $supports;
}, 10, 3);
