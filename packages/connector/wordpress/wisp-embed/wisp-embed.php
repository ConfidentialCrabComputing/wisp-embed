<?php
/**
 * Plugin Name: Wisp Embed
 * Description: An assistant on your shop and one in your back office, connected to your WooCommerce stock, products and requests.
 * Version: 0.6.1
 * Requires at least: 6.5
 * Requires PHP: 8.1
 * Requires Plugins: woocommerce
 * License: AGPL-3.0-only
 * Text Domain: wisp-embed
 */

namespace Wisp\Embed;

if (!defined('ABSPATH')) {
    exit;
}

defined('WISP_EMBED_CONSOLE') || define('WISP_EMBED_CONSOLE', 'https://console.embed.usewisp.io');
defined('WISP_EMBED_PANEL') || define('WISP_EMBED_PANEL', 'https://panel.usewisp.io');
defined('WISP_EMBED_SERVICE') || define('WISP_EMBED_SERVICE', 'https://api.embed.usewisp.io');

const VERSION = '0.6.1';
/** The first version whose tools the Assistants of this one use. Older connections are asked to update. */
const TOOLS_VERSION = '0.6.1';

foreach (['Refusal', 'Store', 'Connection', 'Prices', 'Sale', 'Edits', 'Shop', 'Fields', 'Change', 'ProductChanges', 'Sales', 'NewProducts', 'Orders', 'Coupons', 'TakeBack', 'Proposals', 'Storefront', 'Visitors', 'Routes', 'Site', 'Admin'] as $file) {
    require_once __DIR__ . "/src/$file.php";
}

register_activation_hook(__FILE__, [Store::class, 'install']);

add_action('before_woocommerce_init', function (): void {
    if (class_exists(\Automattic\WooCommerce\Utilities\FeaturesUtil::class)) {
        \Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', __FILE__, true);
    }
});

add_action('plugins_loaded', function (): void {
    if (!class_exists('WooCommerce')) {
        return;
    }
    Store::upgrade();
    Prices::register();
    Edits::register();
    Routes::register();
    Site::register();
    Admin::register(plugin_dir_url(__FILE__));
});
