<?php

namespace Wisp\Embed;

use WC_Product;

/*
 * Keeps approved changes when somebody saves a product page that was open
 * before them. The page carries what it was loaded with. On saving, a field
 * that the person did not touch keeps what the shop holds now, and a field
 * that they did touch wins, as WordPress users expect.
 */
final class Edits
{
    private const FIELD = 'wispLoaded';
    private const VARIATION_FIELD = 'wispVariation';
    private const PRICES = ['_regular_price' => 'regular', '_sale_price' => 'sale', '_sale_price_dates_from' => 'starts', '_sale_price_dates_to' => 'ends'];

    public static function register(): void
    {
        add_action('woocommerce_product_options_general_product_data', [self::class, 'remember']);
        add_action('woocommerce_variation_options_pricing', [self::class, 'rememberVariation'], 10, 3);
        add_filter('wp_insert_post_data', [self::class, 'keepText'], 10, 2);
        add_action('woocommerce_admin_process_product_object', [self::class, 'keepPrices']);
        add_action('woocommerce_admin_process_variation_object', [self::class, 'keepVariation'], 10, 2);
    }

    /** What the form shows, in the words of the form itself. */
    private static function prices(WC_Product $product): array
    {
        ['regular' => $regular, 'sale' => $sale, 'starts' => $starts, 'ends' => $ends] = Sale::of($product);
        return ['regular' => wc_format_localized_price($regular), 'sale' => wc_format_localized_price($sale), 'starts' => (string) Sale::day($starts), 'ends' => (string) Sale::day($ends)];
    }

    private static function shown(WC_Product $product): array
    {
        return [...self::prices($product), 'text' => md5(self::plain($product->get_description('edit'))), 'status' => $product->get_status()];
    }

    private static function plain(string $text): string
    {
        return trim((string) preg_replace('/\s+/', ' ', wp_strip_all_tags($text)));
    }

    public static function remember(): void
    {
        global $post;
        $product = wc_get_product($post->ID ?? 0);
        if ($product) {
            echo '<input type="hidden" name="' . esc_attr(self::FIELD) . '" value="' . esc_attr((string) wp_json_encode(self::shown($product))) . '">';
        }
    }

    /** The variations are shown and saved apart from the product, so each one carries its own prices. */
    public static function rememberVariation(int $index, array $data, \WP_Post $variation): void
    {
        $product = wc_get_product($variation->ID);
        if ($product) {
            echo '<input type="hidden" name="' . esc_attr(self::VARIATION_FIELD . "[$index]") . '" value="' . esc_attr((string) wp_json_encode(self::prices($product))) . '">';
        }
    }

    private static function loaded(): ?array
    {
        return self::read($_POST[self::FIELD] ?? '');
    }

    private static function read(string $sent): ?array
    {
        $loaded = json_decode(sanitize_text_field(wp_unslash($sent)), true);
        if (!is_array($loaded)) {
            return null;
        }
        return $loaded;
    }

    public static function keepText(array $data, array $sent): array
    {
        $loaded = self::loaded();
        $product = wc_get_product((int) ($sent['ID'] ?? 0));
        if (($data['post_type'] ?? '') !== 'product' || !$loaded || !$product) {
            return $data;
        }
        if (md5(self::plain(wp_unslash($data['post_content']))) === $loaded['text']) {
            $data['post_content'] = wp_slash($product->get_description('edit'));
        }
        if ($data['post_status'] === $loaded['status']) {
            $data['post_status'] = $product->get_status();
        }
        return $data;
    }

    public static function keepPrices(WC_Product $product): void
    {
        self::keep($product, self::loaded(), fn (string $field) => (string) ($_POST[$field] ?? ''));
    }

    public static function keepVariation(WC_Product $variation, int $index): void
    {
        self::keep($variation, self::read((string) ($_POST[self::VARIATION_FIELD][$index] ?? '')), fn (string $field) => (string) ($_POST["variable$field"][$index] ?? ''));
    }

    /** @param callable(string): string $sent What the page sends for one of its price fields. */
    private static function keep(WC_Product $product, ?array $loaded, callable $sent): void
    {
        $current = wc_get_product($product->get_id());
        if (!$loaded || !$current) {
            return;
        }
        $now = Sale::of($current);
        $kept = ['regular' => fn () => $product->set_regular_price($now['regular']), 'sale' => fn () => $product->set_sale_price($now['sale']), 'starts' => fn () => $product->set_date_on_sale_from($now['starts']), 'ends' => fn () => $product->set_date_on_sale_to($now['ends'])];
        foreach (self::PRICES as $field => $name) {
            if (trim(sanitize_text_field(wp_unslash($sent($field)))) === $loaded[$name]) {
                $kept[$name]();
            }
        }
    }
}
