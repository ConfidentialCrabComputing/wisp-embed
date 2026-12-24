<?php

/** The hours of the shop are the ones of France. */
update_option('timezone_string', 'Europe/Paris');

/** Opens on the shop, without the sample page and post of WordPress. */
if (!get_option('wispExampleFront')) {
    foreach (['sample-page' => 'page', 'hello-world' => 'post'] as $slug => $type) {
        $sample = get_page_by_path($slug, OBJECT, $type);
        $sample && wp_delete_post($sample->ID, true);
    }
    update_option('show_on_front', 'page');
    update_option('page_on_front', wc_get_page_id('shop'));
    update_option('wispExampleFront', '1');
}

/** Lets a visitor order: delivery in France, paid on delivery. */
if (!get_option('wispExampleOrders')) {
    update_option('woocommerce_cod_settings', ['enabled' => 'yes', 'title' => 'Pay on delivery', 'description' => 'Example shop: nothing is charged.', 'instructions' => '', 'enable_for_methods' => [], 'enable_for_virtual' => 'yes']);
    $zone = new WC_Shipping_Zone();
    $zone->set_zone_name('France');
    $zone->add_location('FR', 'country');
    $zone->save();
    $rate = $zone->add_shipping_method('flat_rate');
    update_option("woocommerce_flat_rate_{$rate}_settings", ['title' => 'Delivery', 'tax_status' => 'none', 'cost' => '6.90']);
    $free = $zone->add_shipping_method('free_shipping');
    update_option("woocommerce_free_shipping_{$free}_settings", ['title' => 'Free delivery', 'requires' => 'min_amount', 'min_amount' => '150']);
    update_option('woocommerce_price_num_decimals', 2);
    update_option('wispExampleOrders', '1');
}

/** Fills a fresh shop with a few products, past orders, a page and two people of the staff. Runs once. */
if (get_option('wispExample')) {
    return;
}
update_option('woocommerce_store_address', '12 North Street');
update_option('woocommerce_store_city', 'Lyon');
update_option('woocommerce_default_country', 'FR');
update_option('woocommerce_currency', 'EUR');
update_option('woocommerce_onboarding_profile', ['skipped' => true]);
update_option('woocommerce_task_list_hidden', 'yes');
update_option('woocommerce_coming_soon', 'no');
update_option('permalink_structure', '/%postname%/');
flush_rewrite_rules();

$products = [
    ['Halden 35 mm f/1.4', 890, 2, 'A fast 35 mm that stays on the camera.', 'At f/1.4 it holds night scenes at 1/125 s. It weighs 418 g and is weather sealed.', 9, ['Mount' => 'Sony E, Nikon Z, L', 'Filter' => '58 mm']],
    ['Norr 50 mm f/1.2', 1290, 0, 'For faces and for the night.', 'Eleven blades and round highlights. It weighs 780 g. It does not exist in Fujifilm X mount.', 4, ['Mount' => 'Sony E, Nikon Z', 'Filter' => '77 mm']],
    ['Pilote R2 body', 1680, 3, 'Full-frame compact, 24 MP.', 'Small enough to live in a coat pocket. Sold body only, with a battery.', 2, ['Mount' => 'Sony E']],
    ['Corde 3 tripod', 240, 14, 'Carbon, 1.08 kg.', '', 1, ['Load' => '8 kg']],
];
$made = [];
foreach ($products as [$name, $price, $stock, $short, $description, $sold, $attributes]) {
    $product = new WC_Product_Simple();
    $product->set_name($name);
    $product->set_regular_price((string) $price);
    $product->set_manage_stock(true);
    $product->set_stock_quantity($stock + $sold);
    $product->set_short_description($short);
    $product->set_description($description);
    $product->set_attributes(array_map(function (string $label, string $value): WC_Product_Attribute {
        $attribute = new WC_Product_Attribute();
        $attribute->set_name($label);
        $attribute->set_options([$value]);
        $attribute->set_visible(true);
        return $attribute;
    }, array_keys($attributes), $attributes));
    $product->save();
    $made[] = [$product, $sold];
}
foreach ($made as $index => [$product, $sold]) {
    $order = wc_create_order();
    $order->add_product($product, $sold);
    $order->set_address(['first_name' => 'Claire', 'last_name' => 'Bonnet', 'email' => 'buyer@mail.example'], 'billing');
    $order->update_meta_data('wispSeed', '1');
    $order->calculate_totals();
    $order->set_date_created(time() - (2 + 5 * $index) * DAY_IN_SECONDS);
    $order->update_status('completed');
    \Automattic\WooCommerce\Admin\API\Reports\Products\DataStore::sync_order_products($order->get_id());
}
wp_insert_post(['post_type' => 'page', 'post_status' => 'publish', 'post_title' => 'Delivery and returns', 'post_content' => '<p>An order placed before 15:00 leaves the same day. Delivery costs €6.90 in France and nothing from €150. You have 30 days to return a product.</p>']);
wp_insert_post(['post_type' => 'page', 'post_status' => 'draft', 'post_title' => 'Private plans', 'post_content' => '<p>SECRET-DRAFT</p>']);
wp_insert_user(['user_login' => 'clerk', 'user_pass' => 'clerk', 'user_email' => 'clerk@shop.example', 'display_name' => 'Nina, shop floor', 'role' => 'subscriber']);
wp_insert_user(['user_login' => 'manager', 'user_pass' => 'manager', 'user_email' => 'manager@shop.example', 'display_name' => 'Sam, shop manager', 'role' => 'shop_manager']);
update_option('wispExample', '1');
