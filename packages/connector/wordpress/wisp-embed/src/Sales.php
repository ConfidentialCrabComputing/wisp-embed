<?php

namespace Wisp\Embed;

use WC_Product;

/*
 * One sale over several products or variations, as one card and one undo. A
 * product whose regular price the law does not let the shop cross out, or
 * that has a sale of its own, starts left out: a person has to tick it.
 */
final class Sales implements Change
{
    private const MOST = 50;

    /** @return WC_Product[] Each product once, a product with variations as all of its variations. */
    private static function products(array $subject): array
    {
        $found = [];
        foreach (array_slice((array) ($subject['productIDs'] ?? []), 0, self::MOST + 1) as $productID) {
            $product = Shop::productOrVariation($productID);
            $each = [$product->get_id() => $product];
            if ($product->is_type('variable')) {
                $each = [];
                foreach ($product->get_children() as $variationID) {
                    $each[$variationID] = Shop::productOrVariation($variationID);
                }
            }
            $found += $each;
        }
        if (!$found || count($found) > self::MOST) {
            throw new Refusal('Give the productIDs, read with readProducts: 1 to ' . self::MOST . '. Each variation counts.');
        }
        return $found;
    }

    public static function mustHave(string $tool, array $subject): void
    {
        foreach (self::products($subject) as $product) {
            if (!Shop::mayEdit($product)) {
                throw new Refusal('notAllowed');
            }
        }
    }

    private static function percent(array $arguments): int
    {
        $percent = filter_var($arguments['percentOff'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 90]]);
        if ($percent === false) {
            throw new Refusal('Give percentOff as a whole number from 1 to 90.');
        }
        return $percent;
    }

    private static function reduced(string $regular, int $percent): string
    {
        return Fields::amount('Sale price', wc_format_decimal((float) $regular * (100 - $percent) / 100, 2, true));
    }

    /** @param WC_Product[] $products */
    private static function names(array $products): string
    {
        return implode(', ', array_map([Shop::class, 'name'], array_values($products)));
    }

    /** What the person should look at before ticking a line that starts left out. */
    private static function careful(array $products): string
    {
        $lowest = array_map(fn (WC_Product $product) => Sale::money(Prices::lowest($product)['price']) . ' for ' . Shop::name($product), array_values($products));
        return 'What starts unticked has a sale already, or sold for less lately. Check before you tick it: in the European Union, the crossed-out price must be the lowest of the last 30 days. That is ' . implode(', ', $lowest) . '.';
    }

    public static function prepare(string $tool, array $arguments): array
    {
        $percent = self::percent($arguments);
        $priced = array_filter(self::products($arguments), fn (WC_Product $product) => (float) $product->get_regular_price('edit') > 0);
        $products = array_filter($priced, fn (WC_Product $product) => (float) self::reduced($product->get_regular_price('edit'), $percent) < (float) $product->get_price('edit'));
        $cheaper = array_diff_key($priced, $products);
        if (!$products) {
            throw new Refusal("None of these can go on sale at −$percent%: they have no price, or already cost less.");
        }
        $careful = array_filter($products, fn (WC_Product $product) => $product->get_sale_price('edit') !== '' || !Sale::mayCrossOut($product, $product->get_regular_price('edit')));
        $notes = ["Each price is $percent% below the regular price."];
        if ($careful) {
            $notes[] = self::careful($careful);
        }
        if ($cheaper) {
            $notes[] = 'Not on this card, because they already cost less: ' . self::names($cheaper) . '.';
        }
        $fields = [];
        foreach ($products as $productID => $product) {
            $tick = 'in';
            if (isset($careful[$productID])) {
                $tick = 'out';
            }
            $fields[] = Fields::price((string) $productID, Shop::name($product), $product->get_price('edit'), self::reduced($product->get_regular_price('edit'), $percent), ['tick' => $tick]);
        }
        $dates = [Fields::day('starts', 'Starts', null, $arguments['starts'] ?? ''), Fields::day('ends', 'Ends', null, $arguments['ends'] ?? '')];
        Sale::checkDates(array_column($dates, 'value', 'name'));
        $count = Shop::name(reset($products));
        if (count($products) > 1) {
            $count = count($products) . ' products';
        }
        return ['title' => "Put $count on sale: −$percent%", 'note' => implode(' ', $notes), 'fields' => [...$fields, ...$dates], 'outcomes' => [['key' => 'start', 'label' => 'Put on sale']]];
    }

    /** Finds the variations with a query that locks too: a plain read before the locks would fix what the rest of the transaction sees. */
    public static function lock(array $subject): void
    {
        global $wpdb;
        $productIDs = array_map('intval', (array) ($subject['productIDs'] ?? []));
        $list = implode(',', [0, ...$productIDs]);
        $variationIDs = $wpdb->get_col("SELECT ID FROM $wpdb->posts WHERE post_parent IN ($list) AND post_type = 'product_variation' AND post_parent > 0 FOR UPDATE");
        ProductChanges::lockAll(array_unique([0, ...$productIDs, ...array_map('intval', $variationIDs)]));
    }

    public static function fingerprint(string $tool, array $subject): string
    {
        return hash('sha256', wp_json_encode([$tool, array_map([Sale::class, 'of'], self::products($subject))]));
    }

    public static function write(string $tool, array $arguments, array $values): array
    {
        Sale::checkDates($values);
        $products = array_filter(self::products($arguments), fn (WC_Product $product) => ($values[$product->get_id()] ?? '') !== '');
        if (!$products) {
            throw new Refusal('Tick at least one product.');
        }
        $before = array_map([Sale::class, 'of'], $products);
        foreach ($products as $productID => $product) {
            Sale::write($product, ['regularPrice' => $before[$productID]['regular'], 'salePrice' => $values[$productID], 'starts' => $values['starts'], 'ends' => $values['ends']]);
        }
        return ['Sale of −' . self::percent($arguments) . '%' . Sale::period($values) . ': ' . self::names($products), ['subject' => ['productIDs' => array_keys($products)], 'sales' => $before]];
    }

    public static function finish(string $tool, array $arguments, array $values, array $applied): string
    {
        return $applied['summary'];
    }

    public static function undo(string $tool, array $inverse, string $since): void
    {
        foreach (self::products($inverse['subject']) as $productID => $product) {
            Sale::put($product, $inverse['sales'][$productID]);
            Prices::forgetSlip($productID, $since);
        }
    }
}
