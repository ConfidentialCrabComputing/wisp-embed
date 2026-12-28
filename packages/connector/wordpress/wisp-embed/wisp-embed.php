<?php
/**
 * Plugin Name: Wisp Embed
 * Description: An assistant on your site and one in WordPress for your team. It uses your pages, your shop and the actions of your other extensions.
 * Version: 0.7.0
 * Requires at least: 6.5
 * Requires PHP: 8.1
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

const VERSION = '0.7.0';
/** The first version whose tools the Assistants of this one use. Older connections are asked to update. */
const TOOLS_VERSION = '0.7.0';

foreach (['Refusal', 'Contacts', 'Fields', 'ActionCard', 'Action', 'ActionEngine', 'Signing'] as $file) {
    require_once __DIR__ . "/shared/$file.php";
}
foreach (['Store', 'Connection', 'Prices', 'Sale', 'Edits', 'Shop', 'Change', 'Actions', 'Content', 'ProductChanges', 'Sales', 'NewProducts', 'Orders', 'Coupons', 'TakeBack', 'Proposals', 'Storefront', 'Visitors', 'Routes', 'Site', 'Admin'] as $file) {
    require_once __DIR__ . "/src/$file.php";
}

register_activation_hook(__FILE__, [Store::class, 'install']);

add_action('before_woocommerce_init', function (): void {
    if (class_exists(\Automattic\WooCommerce\Utilities\FeaturesUtil::class)) {
        \Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility('custom_order_tables', __FILE__, true);
    }
});

add_action('plugins_loaded', function (): void {
    Store::upgrade();
    if (Site::isShop()) {
        Fields::$currency = html_entity_decode(get_woocommerce_currency_symbol());
        Prices::register();
        Edits::register();
    }
    Content::register();
    Routes::register();
    Site::register();
    Admin::register(plugin_dir_url(__FILE__));
});
