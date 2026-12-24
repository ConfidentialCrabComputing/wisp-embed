<?php

namespace Wisp\Embed;

use WC_Product;

/*
 * The price each product sold at, and since when. WooCommerce keeps only the
 * current one, and a sale in the European Union must cross out the lowest
 * price of the 30 days before it.
 */
final class Prices
{
    private const DAYS = 30;

    public static function register(): void
    {
        foreach (['woocommerce_new_product', 'woocommerce_update_product', 'woocommerce_new_product_variation', 'woocommerce_update_product_variation'] as $hook) {
            add_action($hook, [self::class, 'record']);
        }
    }

    /** Starts the history with the prices of today. */
    public static function start(): void
    {
        global $wpdb;
        $table = Store::table('wispPrices');
        if ($wpdb->get_var("SELECT 1 FROM $table LIMIT 1")) {
            return;
        }
        $wpdb->query($wpdb->prepare("INSERT INTO $table (productID, price, createdAt) SELECT post_id, MIN(CAST(meta_value AS DECIMAL(19,4))), %s FROM $wpdb->postmeta WHERE meta_key = '_price' AND meta_value <> '' GROUP BY post_id", Store::now()));
    }

    public static function record(int $productID): void
    {
        global $wpdb;
        $price = wc_get_product($productID)->get_price('edit');
        $table = Store::table('wispPrices');
        $last = $wpdb->get_var($wpdb->prepare("SELECT price FROM $table WHERE productID = %d ORDER BY position DESC LIMIT 1", $productID));
        if ($price === '' || ($last !== null && (float) $last === (float) $price)) {
            return;
        }
        $wpdb->insert($table, ['productID' => $productID, 'price' => $price, 'createdAt' => Store::now()]);
    }

    /** Forgets the prices of a slip that was undone within the hour. One that was shown longer stays: a buyer may have seen it. */
    public static function forgetSlip(int $productID, string $since): void
    {
        global $wpdb;
        if (strtotime("$since UTC") > time() - HOUR_IN_SECONDS) {
            Store::must($wpdb->query($wpdb->prepare('DELETE FROM ' . Store::table('wispPrices') . ' WHERE productID = %d AND createdAt >= %s', $productID, $since)));
            self::record($productID);
        }
    }

    /** The lowest price over the last 30 days, and the day the history starts when it is shorter than that. */
    public static function lowest(WC_Product $product): array
    {
        global $wpdb;
        $since = gmdate('Y-m-d H:i:s', time() - self::DAYS * DAY_IN_SECONDS);
        $rows = $wpdb->get_results($wpdb->prepare('SELECT price, createdAt FROM ' . Store::table('wispPrices') . ' WHERE productID = %d ORDER BY position DESC', $product->get_id()), ARRAY_A);
        $prices = [(float) $product->get_price('edit')];
        foreach ($rows as $row) {
            $prices[] = (float) $row['price'];
            if ($row['createdAt'] <= $since) {
                return ['price' => min($prices), 'knownSince' => null];
            }
        }
        $first = end($rows);
        $knownSince = Store::now();
        if ($first) {
            $knownSince = $first['createdAt'];
        }
        return ['price' => min($prices), 'knownSince' => wp_date('j M Y', (int) strtotime("$knownSince UTC"))];
    }
}
