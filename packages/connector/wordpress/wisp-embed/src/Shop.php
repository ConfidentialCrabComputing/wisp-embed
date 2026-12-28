<?php

namespace Wisp\Embed;

use WC_Product;

/** Reads the WooCommerce shop for the two Assistants. Only facts leave here: no contact, no cost to the public. */
final class Shop
{
    private const SHOWN = 50;
    private const LOW_DAYS = 14;
    private const VARIATIONS_SHOWN = 50;

    public static function product(mixed $productID): WC_Product
    {
        $product = wc_get_product((int) $productID);
        if (!$product || $product->is_type('variation')) {
            throw new Refusal('This product does not exist. Read the list of products.');
        }
        return $product;
    }

    /** One variation has its own stock and prices, so a change can be about it alone. */
    public static function productOrVariation(mixed $productID): WC_Product
    {
        $product = wc_get_product((int) $productID);
        if ($product && $product->is_type('variation') && wc_get_product($product->get_parent_id())) {
            return $product;
        }
        return self::product($productID);
    }

    /** The name of a product, with what makes a variation different from the others. */
    public static function name(WC_Product $product): string
    {
        if (!$product->is_type('variation')) {
            return $product->get_name();
        }
        return $product->get_title() . ' (' . self::plain(wc_get_formatted_variation($product, true, false)) . ')';
    }

    /** Finds the products whose name, text or category has these words. @return WC_Product[] */
    public static function search(string $words, int $limit, string $status): array
    {
        $query = ['limit' => $limit, 'status' => explode(',', $status), 'orderby' => 'date', 'order' => 'DESC'];
        if ($words !== '') {
            $categories = get_terms(['taxonomy' => 'product_cat', 'name__like' => $words, 'fields' => 'ids']);
            $found = array_filter([...\WC_Data_Store::load('product')->search_products($words, '', false, $status !== 'publish', 200), ...get_objects_in_term($categories, 'product_cat')]);
            if (!$found) {
                return [];
            }
            $query['include'] = array_map('intval', $found);
        }
        return wc_get_products($query);
    }

    /** @return array<int, int> Units sold over 30 days, by product. */
    private static function sales(): array
    {
        global $wpdb;
        $since = gmdate('Y-m-d H:i:s', time() - 30 * DAY_IN_SECONDS);
        $rows = $wpdb->get_results($wpdb->prepare("SELECT product_id AS productID, SUM(product_qty) AS sold FROM {$wpdb->prefix}wc_order_product_lookup WHERE date_created >= %s GROUP BY product_id", $since), ARRAY_A);
        return array_map('intval', array_column($rows, 'sold', 'productID'));
    }

    /** @return array<int, int> People waiting for a product, by product. */
    public static function waiting(): array
    {
        global $wpdb;
        $rows = $wpdb->get_results('SELECT productID, COUNT(*) AS people FROM ' . Store::table('wispRequests') . " WHERE state = 'open' GROUP BY productID", ARRAY_A);
        return array_map('intval', array_column($rows, 'people', 'productID'));
    }

    public static function people(int $count): string
    {
        if ($count === 1) {
            return '1 person';
        }
        return "$count people";
    }

    public static function plain(string $html): string
    {
        return trim(html_entity_decode(wp_strip_all_tags(strip_shortcodes($html)), ENT_QUOTES, 'UTF-8'));
    }

    public static function price(WC_Product $product): string
    {
        return self::plain(wc_price((float) wc_get_price_to_display($product)));
    }

    private static function sale(WC_Product $product): ?array
    {
        ['sale' => $sale, 'starts' => $starts, 'ends' => $ends] = Sale::of($product);
        if ($sale === '') {
            return null;
        }
        return ['price' => $sale, 'starts' => Sale::day($starts), 'ends' => Sale::day($ends), 'runsNow' => $product->is_on_sale('edit')];
    }

    /** What each variation has of its own. */
    private static function variations(WC_Product $product): array
    {
        if (!$product->is_type('variable')) {
            return [];
        }
        $variations = array_filter(array_map('wc_get_product', array_slice($product->get_children(), 0, self::VARIATIONS_SHOWN)));
        return ['variations' => array_map(fn (WC_Product $variation) => ['productID' => (string) $variation->get_id(), 'variation' => self::plain(wc_get_formatted_variation($variation, true)), 'stock' => $variation->get_stock_quantity(), 'sharesStock' => $variation->get_manage_stock() === 'parent', 'price' => self::price($variation), 'regularPrice' => $variation->get_regular_price('edit'), 'sale' => self::sale($variation)], array_values($variations))];
    }

    /** The people waiting plus a month of sales, minus the stock. Counted here, so that the Assistant never does it by itself. */
    private static function suggestedOrder(WC_Product $product, array $sales, array $waiting): int
    {
        return max(0, ($waiting[$product->get_id()] ?? 0) + ($sales[$product->get_id()] ?? 0) - (int) $product->get_stock_quantity());
    }

    private static function facts(WC_Product $product, array $sales, array $waiting): array
    {
        return [
            'productID' => (string) $product->get_id(),
            'name' => $product->get_name(),
            'categories' => wp_get_post_terms($product->get_id(), 'product_cat', ['fields' => 'names']),
            'stock' => $product->get_stock_quantity(),
            'stockStatus' => $product->get_stock_status(),
            'soldLast30Days' => $sales[$product->get_id()] ?? 0,
            'peopleWaiting' => $waiting[$product->get_id()] ?? 0,
            'suggestedOrder' => self::suggestedOrder($product, $sales, $waiting),
            'price' => self::price($product),
            'regularPrice' => $product->get_regular_price('edit'),
            'sale' => self::sale($product),
            'photos' => count(array_filter([$product->get_image_id(), ...$product->get_gallery_image_ids()])),
            'hasDescription' => self::isDescribed($product),
            'published' => $product->get_status() === 'publish',
            ...self::variations($product),
            ...(array) apply_filters('wisp_embed_product_facts', [], $product),
        ];
    }

    public static function read(string $tool, array $arguments): array
    {
        if ($tool === 'readProducts') {
            $sales = self::sales();
            $waiting = self::waiting();
            $found = array_values(array_filter(self::search(trim((string) ($arguments['search'] ?? '')), self::SHOWN, 'publish,draft,private,pending'), [self::class, 'mayEdit']));
            return ['note' => 'At most ' . self::SHOWN . ' products. Search by name or by category to narrow. When nothing is found, read them all once with an empty search, and choose by name and category. A stock of null is not tracked.', 'products' => array_map(fn (WC_Product $product) => self::facts($product, $sales, $waiting), $found)];
        }
        if ($tool === 'readProductSheet') {
            $product = self::product($arguments['productID'] ?? 0);
            if (!self::mayEdit($product)) {
                throw new Refusal('notAllowed');
            }
            return self::sheet($product);
        }
        if ($tool === 'readSales') {
            if (!current_user_can('edit_shop_orders')) {
                throw new Refusal('notAllowed');
            }
            return self::readSales((string) ($arguments['state'] ?? ''));
        }
        if ($tool === 'readOrder') {
            return Orders::read($arguments);
        }
        if ($tool === 'readCoupons') {
            return Coupons::read();
        }
        if ($tool === 'readRequests') {
            $restock = [];
            foreach (self::waiting() as $productID => $people) {
                $restock[] = ['productID' => (string) $productID, 'product' => get_the_title($productID), 'people' => $people, 'inStock' => (bool) wc_get_product($productID)?->is_in_stock(), 'languages' => Visitors::languages($productID)];
            }
            return ['restock' => $restock, 'requests' => []];
        }
        throw new Refusal("No tool named $tool");
    }

    private static function sold(int $days): array
    {
        $since = current_datetime()->setTime(0, 0)->modify('-' . ($days - 1) . ' days')->getTimestamp();
        $orders = wc_get_orders(['limit' => -1, 'type' => 'shop_order', 'status' => array_keys(Orders::STATES), 'date_created' => ">=$since"]);
        return ['orders' => count($orders), 'total' => self::plain(wc_price(array_sum(array_map(fn ($order) => (float) $order->get_total(), $orders))))];
    }

    private static function readSales(string $state): array
    {
        $statuses = array_keys(Orders::STATES);
        if (in_array($state, Orders::STATES, true)) {
            $statuses = [array_search($state, Orders::STATES, true)];
        }
        $found = wc_get_orders(['limit' => 50, 'paginate' => true, 'type' => 'shop_order', 'status' => $statuses, 'orderby' => 'date', 'order' => 'DESC']);
        return ['today' => ['date' => wp_date('Y-m-d'), ...self::sold(1)], 'last7Days' => self::sold(7), 'last30Days' => self::sold(30), 'found' => $found->total, 'orders' => array_map([Orders::class, 'facts'], $found->orders)];
    }

    /** WordPress knows rights on products only, so a variation follows its product. */
    public static function mayEdit(WC_Product $product): bool
    {
        $productID = $product->get_id();
        if ($product->is_type('variation')) {
            $productID = $product->get_parent_id();
        }
        return current_user_can('edit_products') && current_user_can('edit_product', $productID);
    }

    public static function specs(WC_Product $product): array
    {
        return array_values(array_map(fn ($attribute) => wc_attribute_label($attribute->get_name()) . ': ' . $product->get_attribute($attribute->get_name()), array_filter($product->get_attributes(), fn ($attribute) => $attribute instanceof \WC_Product_Attribute)));
    }

    private static function sheet(WC_Product $product): array
    {
        $attributes = self::specs($product);
        return ['name' => $product->get_name(), 'short' => self::plain($product->get_short_description()), 'description' => self::plain($product->get_description()), 'specs' => array_values($attributes), 'published' => $product->get_status() === 'publish', 'page' => $product->get_permalink()];
    }

    private static function isDescribed(WC_Product $product): bool
    {
        return self::plain($product->get_description() . $product->get_short_description()) !== '';
    }

    /** Whether a visitor of the shop may see this product. */
    public static function onSite(WC_Product $product): bool
    {
        return $product->get_status() === 'publish' && $product->get_catalog_visibility() !== 'hidden' && post_password_required($product->get_id()) === false;
    }

    public static function publicProduct(mixed $productID): WC_Product
    {
        $product = self::product($productID);
        if (!self::onSite($product)) {
            throw new Refusal('This product is not on the site.');
        }
        return $product;
    }

    public static function availability(WC_Product $product): string
    {
        if (!$product->is_in_stock()) {
            return 'Out of stock';
        }
        $text = self::plain($product->get_availability()['availability'] ?? '');
        if ($text === '') {
            return 'In stock';
        }
        return $text;
    }

    /** What waits on a site, with or without a shop. */
    public static function attention(): array
    {
        $found = [];
        $comments = (int) wp_count_comments()->moderated;
        if ($comments > 0 && current_user_can('moderate_comments')) {
            $found[] = ['key' => 'comments', 'tone' => 'warning', 'title' => "Comments to read: $comments", 'detail' => 'They wait before the site shows them.', 'question' => 'Show me the comments that wait, and prepare what to do with each.'];
        }
        if (Site::isShop()) {
            $found = [...$found, ...self::shopAttention()];
        }
        $order = ['urgent' => 0, 'good' => 1, 'warning' => 2, 'plain' => 3];
        usort($found, fn (array $left, array $right) => $order[$left['tone']] <=> $order[$right['tone']]);
        return array_slice($found, 0, 20);
    }

    private static function shopAttention(): array
    {
        $sales = self::sales();
        $waiting = self::waiting();
        $found = [];
        foreach (self::search('', 200, 'publish') as $product) {
            $name = $product->get_name();
            $productID = $product->get_id();
            $people = $waiting[$productID] ?? 0;
            $sold = $sales[$productID] ?? 0;
            $stock = $product->get_stock_quantity();
            if (!$product->is_in_stock()) {
                $tone = 'warning';
                if ($people > 0) {
                    $tone = 'urgent';
                }
                $found[] = ['key' => "out-$productID", 'tone' => $tone, 'title' => "$name: out of stock", 'detail' => self::people($people) . " waiting, $sold sold in 30 days.", 'question' => "What should we do about $name?"];
            } elseif ($people > 0) {
                $found[] = ['key' => "back-$productID", 'tone' => 'good', 'title' => "$name: back in stock", 'detail' => self::people($people) . ' waiting to hear about it.', 'question' => "Write the message for the people waiting for $name."];
            } elseif ($stock !== null && $sold > 0 && $stock / $sold * 30 <= self::LOW_DAYS) {
                $found[] = ['key' => "low-$productID", 'tone' => 'warning', 'title' => "$name: running out", 'detail' => "$stock in stock, $sold sold in 30 days.", 'question' => "How many $name should we order?"];
            }
            if (!$product->get_image_id() || !self::isDescribed($product)) {
                $found[] = ['key' => "page-$productID", 'tone' => 'plain', 'title' => "$name: incomplete page", 'detail' => 'It has no photo or no description.', 'question' => "Help me complete the page of $name."];
            }
        }
        $toShip = wc_orders_count('processing');
        if ($toShip > 0 && current_user_can('edit_shop_orders')) {
            $title = "$toShip orders to ship";
            if ($toShip === 1) {
                $title = 'One order to ship';
            }
            $found[] = ['key' => 'toShip', 'tone' => 'warning', 'title' => $title, 'detail' => 'They are in WooCommerce, Orders.', 'question' => 'Prepare the shipping of the orders that wait.'];
        }
        return $found;
    }

    /** The public pages and products, as text for the Knowledge Base. Stock and prices are left out, since they change. */
    public static function content(): array
    {
        $files = [];
        $products = [];
        $private = [];
        if (Site::isShop()) {
            $products = array_filter(self::search('', 500, 'publish'), [self::class, 'onSite']);
            $private = array_filter(array_map('wc_get_page_id', ['cart', 'checkout', 'myaccount', 'shop']), fn (int $pageID) => $pageID > 0);
        }
        foreach (array_chunk($products, 50) as $index => $some) {
            $text = "# Products\n\nThe stock and the prices change: read them with readStock.\n\n";
            foreach ($some as $product) {
                $sheet = self::sheet($product);
                $text .= "## {$sheet['name']}\n\n{$sheet['short']}\n\n{$sheet['description']}\n\n" . implode("\n", array_map(fn (string $spec) => "- $spec", $sheet['specs'])) . "\n\n{$sheet['page']}\n\n";
            }
            $files[] = ['name' => 'products-' . ($index + 1) . '.md', 'content' => $text];
        }
        foreach (get_posts(['post_type' => ['page', 'post'], 'post_status' => 'publish', 'has_password' => false, 'numberposts' => 40, 'orderby' => 'type', 'order' => 'ASC', 'exclude' => $private]) as $page) {
            $text = self::plain(do_blocks($page->post_content));
            if ($text !== '') {
                $files[] = ['name' => sanitize_title($page->post_title, 'page') . "-$page->ID.md", 'content' => "# $page->post_title\n\n$text\n\n" . get_permalink($page)];
            }
        }
        return ['files' => array_slice($files, 0, 50)];
    }
}
