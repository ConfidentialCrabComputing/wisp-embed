<?php

namespace Wisp\Embed;

/** A new product, created as a draft. Undoing puts it in the trash, unless somebody changed it since. */
final class NewProducts implements Change
{
    private const CATEGORIES = 30;

    public static function mustHave(string $tool, array $subject): void
    {
        if (!current_user_can('edit_products') || (isset($subject['productID']) && !current_user_can('delete_post', $subject['productID']))) {
            throw new Refusal('notAllowed');
        }
    }

    /** @return array{value: string, label: string}[] The categories of the shop, the most used first. */
    private static function categories(): array
    {
        $terms = get_terms(['taxonomy' => 'product_cat', 'hide_empty' => false, 'orderby' => 'count', 'order' => 'DESC', 'number' => self::CATEGORIES]);
        return array_map(fn (\WP_Term $term) => ['value' => (string) $term->term_id, 'label' => html_entity_decode($term->name)], $terms);
    }

    public static function prepare(string $tool, array $arguments): array
    {
        $name = sanitize_text_field((string) ($arguments['name'] ?? ''));
        if ($name === '') {
            throw new Refusal('Give the name of the product.');
        }
        $fields = [
            Fields::make('name', 'Name', 'text', null, $name),
            Fields::price('price', 'Price', null, $arguments['price'] ?? ''),
            Fields::make('description', 'Description', 'longText', null, sanitize_textarea_field((string) ($arguments['description'] ?? '')), ['optional' => true]),
        ];
        $note = 'It is created as a draft: the site does not show it until you publish it. Add its photos on its page.';
        $categories = self::categories();
        if ($categories) {
            $wanted = mb_strtolower(trim((string) ($arguments['category'] ?? '')));
            $found = array_values(array_filter($categories, fn (array $category) => mb_strtolower($category['label']) === $wanted));
            $chosen = $found[0]['value'] ?? (string) get_option('default_product_cat');
            if ($wanted !== '' && !$found) {
                $note .= " Check the category: this shop has none named “{$arguments['category']}”.";
            }
            if (!in_array($chosen, array_column($categories, 'value'), true)) {
                $chosen = $categories[0]['value'];
            }
            $fields[] = Fields::make('category', 'Category', 'choice', null, $chosen, ['options' => $categories]);
        }
        $stock = '';
        if (isset($arguments['stock'])) {
            $stock = max(0, (int) $arguments['stock']);
        } else {
            $note .= ' Leave the stock empty when the shop does not count it.';
        }
        $fields[] = Fields::make('stock', 'In stock', 'number', null, $stock, ['minimum' => 0, 'maximum' => 9999, 'optional' => true]);
        if (get_posts(['post_type' => 'product', 'title' => $name, 'post_status' => ['publish', 'draft', 'private', 'pending'], 'numberposts' => 1, 'fields' => 'ids'])) {
            $note .= ' Check first: a product with this name is already in the shop.';
        }
        return ['title' => "Create the product $name", 'note' => $note, 'fields' => $fields, 'outcomes' => [['key' => 'create', 'label' => 'Create the draft']]];
    }

    public static function lock(array $subject): void
    {
        if (isset($subject['productID'])) {
            ProductChanges::lockAll([(int) $subject['productID']]);
        }
    }

    public static function fingerprint(string $tool, array $subject): string
    {
        if (!isset($subject['productID'])) {
            return hash('sha256', $tool);
        }
        $product = Shop::product($subject['productID']);
        return hash('sha256', wp_json_encode([$product->get_status(), $product->get_name(), Sale::of($product), $product->get_description('edit'), $product->get_short_description('edit'), $product->get_stock_quantity('edit'), $product->get_category_ids('edit'), $product->get_image_id('edit'), $product->get_gallery_image_ids('edit'), $product->get_type(), count($product->get_attributes('edit'))]));
    }

    public static function write(string $tool, array $arguments, array $values): array
    {
        $product = new \WC_Product_Simple();
        $product->set_name($values['name']);
        $product->set_status('draft');
        $product->set_regular_price((string) $values['price']);
        $product->set_description($values['description']);
        if (isset($values['category'])) {
            $product->set_category_ids([(int) $values['category']]);
        }
        if ($values['stock'] !== '') {
            $product->set_manage_stock(true);
            $product->set_stock_quantity($values['stock']);
        }
        $productID = $product->save();
        if (!$productID) {
            throw new Refusal('WooCommerce did not create this product.');
        }
        return ["Draft created: {$values['name']}, " . Sale::money($values['price']), ['subject' => ['productID' => $productID]]];
    }

    public static function finish(string $tool, array $arguments, array $values, array $applied): string
    {
        return $applied['summary'];
    }

    public static function undo(string $tool, array $inverse, string $since): void
    {
        if (!Shop::product($inverse['subject']['productID'])->delete(false)) {
            throw new Refusal('WooCommerce did not put this product in the trash.');
        }
    }
}
