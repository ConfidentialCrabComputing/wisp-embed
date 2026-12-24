<?php

namespace Wisp\Embed;

use WC_Product;

/** The changes of one product: stock, price, sale, visibility, description, and the message to the people who wait for it. */
final class ProductChanges implements Change
{
    private const VISIBILITY = [['value' => 'yes', 'label' => 'Published'], ['value' => 'no', 'label' => 'Draft']];
    /** These also work on one variation of a product. */
    private const EACH_VARIATION = ['proposeStockChange', 'proposePriceChange', 'proposeSale', 'proposeSaleEnd'];

    private static function product(string $tool, array $subject): WC_Product
    {
        $productID = $subject['productID'] ?? 0;
        if (in_array($tool, self::EACH_VARIATION, true)) {
            return Shop::productOrVariation($productID);
        }
        return Shop::product($productID);
    }

    /** Only what the change touches is watched, so two changes to different parts of a product both go through. */
    public static function fingerprint(string $tool, array $subject): string
    {
        global $wpdb;
        $product = self::product($tool, $subject);
        $watched = match ($tool) {
            'proposeStockChange' => self::number($wpdb->get_var($wpdb->prepare("SELECT meta_value FROM $wpdb->postmeta WHERE post_id = %d AND meta_key = '_stock'", $product->get_id()))),
            'proposePriceChange', 'proposeSale', 'proposeSaleEnd' => Sale::of($product),
            'proposePublication' => $product->get_status(),
            'draftProductText' => $product->get_description('edit'),
            default => '',
        };
        return hash('sha256', wp_json_encode([$tool, $product->get_id(), $watched]));
    }

    private static function number(?string $stored): ?float
    {
        if ($stored === null) {
            return null;
        }
        return (float) $stored;
    }

    public static function mustHave(string $tool, array $subject): void
    {
        if (!Shop::mayEdit(self::product($tool, $subject)) || ($tool === 'proposePublication' && !current_user_can('publish_products'))) {
            throw new Refusal('notAllowed');
        }
    }

    private static function visibility(bool $published): string
    {
        if ($published) {
            return 'yes';
        }
        return 'no';
    }

    private static function reason(array $arguments): string
    {
        $reason = sanitize_text_field((string) ($arguments['reason'] ?? ''));
        if ($reason === '') {
            return 'Stock count';
        }
        return $reason;
    }

    /** A product with variations has no stock and no price of its own to change, unless its variations share one stock. */
    private static function mustCount(WC_Product $product): void
    {
        $name = Shop::name($product);
        $managed = $product->get_manage_stock();
        if ($managed === 'parent') {
            throw new Refusal("$name shares its stock with the other variations. Use the productID of the product itself: {$product->get_parent_id()}.");
        }
        if ($managed === true) {
            return;
        }
        if ($product->is_type('variable')) {
            throw new Refusal("Each variation of $name has its own stock. Use the productID of the variation, given by readProducts.");
        }
        throw new Refusal("WooCommerce does not track the stock of $name on its page. Turn on stock management for it first.");
    }

    private static function mustHavePrice(WC_Product $product): void
    {
        if ($product->is_type('variable')) {
            throw new Refusal("Each variation of {$product->get_name()} has its own price. Use the productID of the variation, given by readProducts.");
        }
    }

    public static function prepare(string $tool, array $arguments): array
    {
        $product = self::product($tool, $arguments);
        $name = Shop::name($product);
        if ($tool === 'proposeStockChange') {
            self::mustCount($product);
            return ['title' => "Correct the stock of $name", 'note' => '', 'fields' => [
                Fields::make('stock', 'In stock', 'number', (int) $product->get_stock_quantity(), max(0, (int) ($arguments['stock'] ?? 0)), ['minimum' => 0, 'maximum' => 9999]),
                Fields::make('reason', 'Reason', 'text', null, self::reason($arguments)),
            ]];
        }
        if ($tool === 'proposePriceChange') {
            self::mustHavePrice($product);
            Sale::checkPrice($product, Fields::amount('Price', $arguments['price'] ?? ''));
            return ['title' => "Change the price of $name", 'note' => 'The regular price. A sale price stays as it is.', 'fields' => [Fields::price('price', 'Price', $product->get_regular_price('edit'), $arguments['price'] ?? '')]];
        }
        if ($tool === 'proposeSale') {
            self::mustHavePrice($product);
            $now = Sale::of($product);
            $regular = Fields::price('regularPrice', 'Regular price', $now['regular'], $arguments['regularPrice'] ?? $now['regular']);
            $fields = [$regular, Fields::price('salePrice', 'Sale price', $now['sale'], $arguments['salePrice'] ?? '')];
            foreach (['starts' => 'Starts', 'ends' => 'Ends'] as $end => $label) {
                $fields[] = Fields::day($end, $label, Sale::day($now[$end]), $arguments[$end] ?? '');
            }
            Sale::check(array_column($fields, 'value', 'name'));
            return ['title' => "Put $name on sale", 'note' => Sale::note($product, $regular['value'], $fields[1]['value']), 'fields' => $fields, 'outcomes' => Sale::outcomes($product, $regular['value'], $fields[1]['value'])];
        }
        if ($tool === 'proposeSaleEnd') {
            $now = Sale::of($product);
            if ($now['sale'] === '') {
                throw new Refusal("$name is not on sale.");
            }
            return ['title' => "End the sale of $name", 'note' => 'The product goes back to its regular price.', 'fields' => [Fields::price('price', 'Price', $now['sale'], $arguments['price'] ?? $now['regular'])]];
        }
        if ($tool === 'proposePublication') {
            $note = '';
            if ($product->get_catalog_visibility() === 'hidden') {
                $note = 'WooCommerce hides this product from the shop pages. Publishing does not change that.';
            }
            return ['title' => "Status of $name", 'note' => $note, 'fields' => [Fields::make('published', 'Status', 'choice', self::visibility($product->get_status() === 'publish'), self::visibility(($arguments['published'] ?? false) === true), ['options' => self::VISIBILITY])]];
        }
        if ($tool === 'draftProductText') {
            return ['title' => "Rewrite the description of $name", 'note' => 'The new text replaces the current one on the product page.', 'fields' => [Fields::make('description', 'Description', 'longText', wp_strip_all_tags($product->get_description('edit')), sanitize_textarea_field((string) ($arguments['description'] ?? '')))]];
        }
        if ($tool === 'draftRestockMessage') {
            return Visitors::prepare($product, (string) ($arguments['message'] ?? ''));
        }
        throw new Refusal("No change named $tool");
    }

    public static function lock(array $subject): void
    {
        self::lockAll([(int) ($subject['productID'] ?? 0)]);
    }

    /** @param int[] $productIDs */
    public static function lockAll(array $productIDs): void
    {
        global $wpdb;
        $list = implode(',', array_map('intval', $productIDs));
        $wpdb->get_results("SELECT ID FROM $wpdb->posts WHERE ID IN ($list) ORDER BY ID FOR UPDATE");
        $wpdb->get_results("SELECT meta_id FROM $wpdb->postmeta WHERE post_id IN ($list) AND meta_key IN ('_stock', '_regular_price', '_sale_price', '_sale_price_dates_from', '_sale_price_dates_to') ORDER BY meta_id FOR UPDATE");
        foreach ($productIDs as $productID) {
            clean_post_cache($productID);
            wc_delete_product_transients($productID);
        }
    }

    public static function write(string $tool, array $arguments, array $values): array
    {
        $product = self::product($tool, $arguments);
        $name = Shop::name($product);
        $subject = ['subject' => ['productID' => $product->get_id()]];
        if ($tool === 'proposeStockChange') {
            $before = (int) $product->get_stock_quantity();
            wc_update_product_stock($product, $values['stock'], 'set');
            return ["Stock of $name: $before → {$values['stock']} ({$values['reason']})", [...$subject, 'stock' => $before]];
        }
        if ($tool === 'proposePriceChange') {
            Sale::checkPrice($product, (string) $values['price']);
            $before = $product->get_regular_price('edit');
            $product->set_regular_price((string) $values['price']);
            $product->save();
            return ["Price of $name: " . Sale::money($before) . ' → ' . Sale::money($values['price']), [...$subject, 'price' => $before]];
        }
        if ($tool === 'proposeSale') {
            Sale::check($values);
            $before = Sale::of($product);
            return [Sale::write($product, $values), [...$subject, 'sale' => $before]];
        }
        if ($tool === 'proposeSaleEnd') {
            $before = Sale::of($product);
            $summary = Sale::end($product);
            if ((float) $values['price'] !== (float) $before['regular']) {
                $product->set_regular_price((string) $values['price']);
                $product->save();
                $summary .= ', now ' . Sale::money($values['price']);
            }
            return [$summary, [...$subject, 'sale' => $before]];
        }
        if ($tool === 'proposePublication') {
            $before = $product->get_status();
            [$status, $word] = ['draft', 'draft'];
            if ($values['published'] === 'yes') {
                [$status, $word] = ['publish', 'published'];
            }
            $product->set_status($status);
            $product->save();
            return ["$name: $word", [...$subject, 'status' => $before]];
        }
        if ($tool === 'draftProductText') {
            $before = $product->get_description('edit');
            $product->set_description($values['description']);
            $product->save();
            return ["Description of $name rewritten", [...$subject, 'description' => $before]];
        }
        [$messageID, $kind] = Visitors::keep($product, $values['body']);
        return ['Message about ' . $name . ' for ' . Shop::people(Shop::waiting()[$product->get_id()] ?? 0), [...$subject, 'messageID' => $messageID, 'kind' => $kind]];
    }

    public static function finish(string $tool, array $arguments, array $values, array $applied): string
    {
        if ($tool !== 'draftRestockMessage' || $values['outcome'] !== 'send') {
            return $applied['summary'];
        }
        $entry = Store::row('wispLog', 'entryID', $applied['entryID']);
        $result = Visitors::send(json_decode($entry['inverse'], true)['messageID'], false);
        $counts = array_filter(['calls to make' => count($result['toCall']), 'not sent' => $result['failed']]);
        $rest = implode('', array_map(fn (string $what, int $count) => ", $what $count", array_keys($counts), $counts));
        return "Sent: {$applied['summary']}. E-mails {$result['sent']}$rest";
    }

    public static function undo(string $tool, array $inverse, string $since): void
    {
        global $wpdb;
        if (isset($inverse['messageID'])) {
            if (!$wpdb->delete(Store::table('wispMessages'), ['messageID' => $inverse['messageID'], 'state' => 'draft'])) {
                throw new Refusal('changedSince');
            }
            return;
        }
        $product = self::product($tool, $inverse['subject']);
        if (isset($inverse['stock'])) {
            wc_update_product_stock($product, $inverse['stock'], 'set');
            return;
        }
        if (isset($inverse['sale'])) {
            Sale::put($product, $inverse['sale']);
        }
        if (isset($inverse['price'])) {
            $product->set_regular_price($inverse['price']);
        }
        if (isset($inverse['status'])) {
            $product->set_status($inverse['status']);
        }
        if (isset($inverse['description'])) {
            $product->set_description($inverse['description']);
        }
        $product->save();
        if (isset($inverse['sale']) || isset($inverse['price'])) {
            Prices::forgetSlip($product->get_id(), $since);
        }
    }
}
