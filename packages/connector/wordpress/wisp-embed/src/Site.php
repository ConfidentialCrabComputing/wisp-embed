<?php

namespace Wisp\Embed;

/** Puts the public Assistant on every page of the shop, with the tools of this connector. */
final class Site
{
    public static function isShop(): bool
    {
        return class_exists('WooCommerce');
    }

    /** The right to look after the Assistant here: the shop when there is one, else the pages of everybody. */
    public static function manageRight(): string
    {
        if (self::isShop()) {
            return 'manage_woocommerce';
        }
        return 'edit_others_posts';
    }

    public static function register(): void
    {
        add_action('wp_enqueue_scripts', [self::class, 'scripts']);
        add_filter('wp_script_attributes', [self::class, 'attributes']);
        add_action('wp_head', [self::class, 'questions']);
        add_filter('woocommerce_get_price_html', [self::class, 'saleEnd'], 10, 2);
        add_action('template_redirect', [self::class, 'keepOut']);
        add_action('wp_footer', [self::class, 'preview']);
    }

    /** Before visitors see the Assistant, the people who manage the shop try it on the real pages. */
    private static function isPreview(): bool
    {
        return Connection::current() !== null && !Connection::isShown() && current_user_can(self::manageRight());
    }

    /** Keeps a page that only the people of the shop may see out of the caches. */
    public static function keepOut(): void
    {
        if (self::isPreview()) {
            defined('DONOTCACHEPAGE') || define('DONOTCACHEPAGE', true);
            nocache_headers();
        }
    }

    public static function preview(): void
    {
        if (!self::isPreview()) {
            return;
        }
        $isFrench = str_starts_with(get_user_locale(), 'fr');
        [$title, $text, $show, $back] = ['Only your team sees this assistant', 'Open it and try it as a visitor would. Your visitors see nothing yet.', 'Show it to my visitors', 'Later'];
        if ($isFrench) {
            [$title, $text, $show, $back] = ['Seule votre équipe voit cet assistant', 'Ouvrez-le et essayez-le comme un visiteur. Vos visiteurs ne voient encore rien.', 'Le montrer à mes visiteurs', 'Plus tard'];
        }
        echo '<aside id="wispPreview" aria-label="Wisp"><p><strong>' . esc_html($title) . '</strong><br>' . esc_html($text) . '</p><form method="post" action="' . esc_url(admin_url('admin-post.php')) . '"><input type="hidden" name="action" value="wispShow">';
        wp_nonce_field('wispShow');
        echo '<button>' . esc_html($show) . '</button> <a href="' . esc_url(admin_url('admin.php?page=wisp-embed')) . '">' . esc_html($back) . '</a></form></aside>';
        echo '<script>document.addEventListener("visibilitychange",async()=>{if(document.visibilityState==="visible"&&(await(await fetch(' . wp_json_encode(rest_url('wisp/v1/shown')) . ')).json()).previewed===false){location.reload()}})</script>';
        echo '<style>#wispPreview{position:fixed;left:16px;bottom:16px;z-index:99990;box-sizing:border-box;width:min(400px,calc(100vw - 112px));padding:16px 18px;border-radius:14px;background:#1c1b19;color:#fff;font:400 15px/1.45 system-ui,sans-serif;box-shadow:0 12px 40px #0004}#wispPreview p{margin:0 0 12px}#wispPreview form{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin:0}#wispPreview button{margin:0;padding:10px 16px;border:0;border-radius:99px;background:#ffc16d;color:#1c1b19;font:600 15px/1.3 system-ui,sans-serif;cursor:pointer}#wispPreview a{color:#fff;font-size:15px}#wispPreview :is(button,a):focus-visible{outline:3px solid #fff;outline-offset:2px}</style>';
    }

    public static function scripts(): void
    {
        $connection = Connection::current();
        if (!$connection || (!Connection::isShown() && !self::isPreview())) {
            return;
        }
        $options = ['strategy' => 'defer', 'in_footer' => true];
        wp_enqueue_script('wisp-embed-panel', WISP_EMBED_PANEL . "/embed/v1/{$connection['installationID']}.js", [], null, $options);
        wp_enqueue_script('wisp-embed-site', plugins_url('assets/site.js', __DIR__), ['wisp-embed-panel'], VERSION, $options);
    }

    /** Suggests questions that make sense on the page that is open. */
    public static function questions(): void
    {
        if (!Connection::current() || !self::isShop() || !is_product() || (!Connection::isShown() && !self::isPreview())) {
            return;
        }
        $isFrench = str_starts_with(get_locale(), 'fr');
        $product = wc_get_product(get_the_ID());
        $questions = ['Is it right for me?', 'How long does delivery take?', 'Can I return it?'];
        if ($isFrench) {
            $questions = ['Est-ce qu’il me convient ?', 'Quels sont les délais de livraison ?', 'Puis-je le retourner ?'];
        }
        if ($product && !$product->is_in_stock()) {
            $questions = ['Tell me when it is back', 'What else would suit me?'];
            if ($isFrench) {
                $questions = ['Prévenez-moi de son retour', 'Qu’est-ce qui me conviendrait aussi ?'];
            }
        }
        echo '<meta name="wisp-questions" content="' . esc_attr((string) wp_json_encode($questions, JSON_UNESCAPED_UNICODE)) . '">';
    }

    /** A sale with a last day says it beside its price, so that nobody has to ask. */
    public static function saleEnd(string $price, \WC_Product $product): string
    {
        $end = $product->get_date_on_sale_to();
        if (!$end || !$product->is_on_sale() || !is_product() || is_admin()) {
            return $price;
        }
        $text = 'Until ' . wp_date(get_option('date_format'), $end->getTimestamp());
        if (str_starts_with(get_locale(), 'fr')) {
            $text = 'Jusqu’au ' . wp_date(get_option('date_format'), $end->getTimestamp());
        }
        return $price . ' <small class="wispSaleEnd">' . esc_html($text) . '</small>';
    }

    public static function attributes(array $attributes): array
    {
        $id = $attributes['id'] ?? '';
        if ($id === 'wisp-embed-panel-js') {
            $attributes['referrerpolicy'] = 'no-referrer';
        }
        if ($id === 'wisp-embed-site-js') {
            $attributes['data-base'] = untrailingslashit(rest_url('wisp/v1'));
            if (!self::isShop()) {
                return $attributes;
            }
            $attributes['data-reads'] = 'readStock';
            $attributes = [...$attributes, ...Storefront::cart()];
            $attributes['data-requests'] = 'requestRestock';
        }
        return $attributes;
    }
}
