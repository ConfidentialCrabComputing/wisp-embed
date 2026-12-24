<?php

namespace Wisp\Embed;

use WC_Product;

/** What the Assistant of the site knows of the products, and where the basket of the visitor is. */
final class Storefront
{
    private const SHOWN = 60;
    private const VERSIONS = 40;

    /** The products on the site that match some words, or the ones named by their ID. */
    public static function stock(array $arguments): array
    {
        $wanted = array_slice(array_map('intval', (array) ($arguments['productIDs'] ?? [])), 0, self::SHOWN);
        $products = Shop::search(sanitize_text_field((string) ($arguments['search'] ?? '')), self::SHOWN, 'publish');
        if ($wanted) {
            $products = array_filter(array_map('wc_get_product', $wanted));
        }
        return ['products' => array_map([self::class, 'facts'], array_values(array_filter($products, [Shop::class, 'onSite'])))];
    }

    private static function facts(WC_Product $product): array
    {
        $image = wp_get_attachment_image_url((int) $product->get_image_id(), 'woocommerce_thumbnail');
        return [
            'productID' => (string) $product->get_id(),
            'name' => $product->get_name(),
            'fits' => implode('. ', Shop::specs($product)),
            'choices' => self::choices($product),
            ...self::sharedStock($product),
            'versions' => self::versions($product),
            'price' => Shop::price($product),
            'regularPrice' => self::money($product->get_regular_price()),
            'onSale' => $product->is_on_sale(),
            'saleEnds' => Sale::day(Sale::of($product)['ends']),
            'inStock' => $product->is_in_stock() && $product->is_purchasable(),
            'availability' => Shop::availability($product),
            'page' => $product->get_permalink(),
            'image' => $image,
        ];
    }

    /** The versions that the shop fits to one product, only when the buyer has to choose. */
    private static function choices(WC_Product $product): array
    {
        $choices = (array) apply_filters('wisp_embed_choices', [], $product);
        if (count($choices) < 2) {
            return [];
        }
        return array_values($choices);
    }

    /** Several mounts or sizes on one page without variations share one stock, so nobody knows how many of one are left. */
    private static function sharedStock(WC_Product $product): array
    {
        $several = array_filter(Shop::specs($product), fn (string $spec) => preg_match('/, | \\| /', $spec) === 1);
        if ($product->is_type('variable') || !$several) {
            return [];
        }
        $names = implode('. ', $several);
        return ['stockNote' => "The shop counts one stock for the whole product. When the person asks for one version of it, such as one among $names, say that the product is in stock, that how many of this version are left is not known, and that the shop checks it when it prepares the order."];
    }

    /** The variations of WooCommerce, each with its own price and stock. One that leaves something to choose is bought on its page. */
    private static function versions(WC_Product $product): array
    {
        if (!$product->is_type('variable')) {
            return [];
        }
        $variations = array_filter(array_map('wc_get_product', array_slice($product->get_visible_children(), 0, self::VERSIONS)));
        $complete = array_filter($variations, fn (WC_Product $variation) => !in_array('', $variation->get_variation_attributes(), true));
        return array_values(array_map(fn (WC_Product $variation) => ['productID' => (string) $variation->get_id(), 'name' => wp_strip_all_tags(wc_get_formatted_variation($variation, true, false)), 'price' => Shop::price($variation), 'inStock' => $variation->is_in_stock() && $variation->is_purchasable()], $complete));
    }

    private static function money(string $amount): string
    {
        if ($amount === '') {
            return '';
        }
        return Sale::money($amount);
    }

    /** What the script of the site needs to use the basket of WooCommerce. A nonce only goes to a signed-in buyer, so that a cached page holds none. */
    public static function cart(): array
    {
        $nonce = '';
        if (is_user_logged_in()) {
            $nonce = wp_create_nonce('wp_rest');
        }
        return [
            'data-cart' => 'woocommerce',
            'data-store' => untrailingslashit(rest_url('wc/store/v1')),
            'data-nonce' => $nonce,
            'data-cart-page' => wc_get_cart_url(),
            'data-checkout-page' => wc_get_checkout_url(),
        ];
    }
}
