<?php

namespace Wisp\Embed;

const VERSION = '0.1.0';
/** The first version whose tools the Assistants of this one use. Older connections are asked to update. */
const TOOLS_VERSION = '0.1.0';

/** An address of Wisp. The environment replaces it on a machine of Wisp. */
function address(string $name, string $usual): string
{
    $given = getenv($name);
    if (is_string($given) && $given !== '') {
        return $given;
    }
    return $usual;
}

define('WISP_EMBED_CONSOLE', address('WISP_EMBED_CONSOLE', 'https://console.embed.usewisp.io'));
define('WISP_EMBED_PANEL', address('WISP_EMBED_PANEL', 'https://panel.usewisp.io'));
define('WISP_EMBED_SERVICE', address('WISP_EMBED_SERVICE', 'https://api.embed.usewisp.io'));

foreach (['Refusal', 'Contacts', 'Fields', 'ActionCard', 'Action', 'ActionEngine', 'Signing'] as $file) {
    require_once __DIR__ . "/../shared/$file.php";
}
foreach (['Store', 'Rights', 'Connection', 'ShopActions', 'DeclaredTools', 'Actions', 'Proposals', 'Storefront', 'Basket', 'Site', 'API', 'Page'] as $file) {
    require_once __DIR__ . "/$file.php";
}
