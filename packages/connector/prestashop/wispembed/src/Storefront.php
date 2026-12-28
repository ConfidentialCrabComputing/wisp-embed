<?php

namespace Wisp\Embed;

use CMS;
use Configuration;
use Context;
use Product;
use Shop;
use StockAvailable;
use Validate;

/** What any visitor of the shop may see: the products on the site, and the public pages. */
final class Storefront
{
    private const SHOWN = 30;
    private const VERSIONS = 40;

    private static function money(float $amount): string
    {
        return Context::getContext()->getCurrentLocale()->formatPrice($amount, Context::getContext()->currency->iso_code);
    }

    /** @return int[] The products that the site shows, best match first. */
    private static function found(string $search): array
    {
        $prefix = _DB_PREFIX_;
        $shopID = (int) Context::getContext()->shop->id;
        $language = (int) Context::getContext()->language->id;
        $points = '0';
        foreach (array_filter(explode(' ', trim($search)), fn (string $word) => mb_strlen($word) > 1) as $word) {
            $points .= " + (l.name LIKE '%" . pSQL($word) . "%') * 2 + (l.description_short LIKE '%" . pSQL($word) . "%')";
        }
        $having = '';
        if ($points !== '0') {
            $having = 'HAVING points > 0';
        }
        $rows = Store::rows("SELECT p.id_product, $points AS points FROM {$prefix}product p JOIN {$prefix}product_shop s ON s.id_product = p.id_product AND s.id_shop = $shopID JOIN {$prefix}product_lang l ON l.id_product = p.id_product AND l.id_lang = $language AND l.id_shop = $shopID WHERE s.active = 1 AND s.visibility IN ('both', 'catalog', 'search') $having ORDER BY points DESC, l.name LIMIT " . self::SHOWN);
        return array_map('intval', array_column($rows, 'id_product'));
    }

    public static function stock(array $arguments): array
    {
        $wanted = array_slice(array_map('intval', array_filter((array) ($arguments['productIDs'] ?? []), 'is_scalar')), 0, self::SHOWN);
        if (!$wanted) {
            $wanted = self::found((string) ($arguments['search'] ?? ''));
        }
        return ['products' => array_values(array_filter(array_map([self::class, 'facts'], $wanted)))];
    }

    /** Whether this visitor may see the product: it is on the site, and open to their group. */
    public static function isPublic(Product $product): bool
    {
        return Validate::isLoadedObject($product) && $product->active && $product->visibility !== 'none' && $product->isAssociatedToShop() && $product->checkAccess((int) (Context::getContext()->customer->id ?? 0));
    }

    private static function facts(int $productID): ?array
    {
        $language = (int) Context::getContext()->language->id;
        $product = new Product($productID, true, $language);
        if (!self::isPublic($product)) {
            return null;
        }
        $regular = (float) Product::getPriceStatic($productID, true, null, 6, null, false, false);
        $now = (float) Product::getPriceStatic($productID, true, null, 6);
        $versions = self::versions($product, $language);
        $features = array_map(fn (array $feature) => "{$feature['name']}: {$feature['value']}", Product::getFrontFeaturesStatic($language, $productID));
        $cover = Product::getCover($productID);
        $image = '';
        if ($cover) {
            $image = Context::getContext()->link->getImageLink($product->link_rewrite, (string) $cover['id_image'], 'home_default');
        }
        $stock = StockAvailable::getQuantityAvailableByProduct($productID, 0);
        $inStock = $stock > 0 || Product::isAvailableWhenOutOfStock(StockAvailable::outOfStock($productID));
        return [
            'productID' => (string) $productID,
            'name' => $product->name,
            'fits' => implode('. ', $features),
            'about' => mb_substr(Fields::plain((string) $product->description_short), 0, 400),
            'choices' => [],
            'versions' => $versions,
            'price' => self::money($now),
            'regularPrice' => self::money($regular),
            'onSale' => round($now, 2) < round($regular, 2),
            'inStock' => $inStock && $product->available_for_order,
            'availability' => self::availability($stock, $inStock),
            'page' => Context::getContext()->link->getProductLink($product),
            'image' => $image,
        ];
    }

    private static function availability(int $stock, bool $inStock): string
    {
        if (!$inStock) {
            return 'Out of stock';
        }
        if ($stock > 0 && Configuration::get('PS_DISPLAY_QTIES')) {
            return "$stock in stock";
        }
        return 'In stock';
    }

    /** The combinations of a product, each bought by its own ID, such as 12-34. */
    private static function versions(Product $product, int $language): array
    {
        $versions = [];
        foreach ((array) $product->getAttributesResume($language, ': ', ', ') as $version) {
            if (!is_array($version) || count($versions) >= self::VERSIONS) {
                continue;
            }
            $versionID = (int) $version['id_product_attribute'];
            $names = array_map(fn (string $part) => trim((string) strrchr(": $part", ':'), ': '), explode(', ', (string) $version['attribute_designation']));
            $versions[] = ['productID' => "{$product->id}-$versionID", 'name' => implode(', ', $names), 'price' => self::money((float) Product::getPriceStatic((int) $product->id, true, $versionID, 6)), 'inStock' => StockAvailable::getQuantityAvailableByProduct((int) $product->id, $versionID) > 0 || Product::isAvailableWhenOutOfStock(StockAvailable::outOfStock((int) $product->id))];
        }
        return $versions;
    }

    /** The public pages and products, as text for the Knowledge Base. Stock and prices are left out, since they change. */
    public static function content(): array
    {
        $language = (int) Configuration::get('PS_LANG_DEFAULT');
        $files = [];
        $prefix = _DB_PREFIX_;
        $shopID = (int) Shop::getContextShopID();
        $rows = Store::rows("SELECT p.id_product FROM {$prefix}product p JOIN {$prefix}product_shop s ON s.id_product = p.id_product AND s.id_shop = $shopID WHERE s.active = 1 AND s.visibility <> 'none' LIMIT 500");
        foreach (array_chunk($rows, 50) as $index => $some) {
            $text = "# Products\n\nThe stock and the prices change: read them with readStock.\n\n";
            foreach ($some as $row) {
                $product = new Product((int) $row['id_product'], false, $language);
                $text .= "## $product->name\n\n" . Fields::plain((string) $product->description_short) . "\n\n" . Fields::plain((string) $product->description) . "\n\n" . Context::getContext()->link->getProductLink($product) . "\n\n";
            }
            $files[] = ['name' => 'products-' . ($index + 1) . '.md', 'content' => $text];
        }
        foreach (array_slice(CMS::getCMSPages($language, null, true, $shopID), 0, 40) as $page) {
            $files[] = ['name' => "{$page['link_rewrite']}-{$page['id_cms']}.md", 'content' => "# {$page['meta_title']}\n\n" . html_entity_decode(Fields::plain((string) $page['content'])) . "\n\n" . Context::getContext()->link->getCMSLink((int) $page['id_cms'])];
        }
        return ['files' => $files];
    }
}
