<?php

namespace Wisp\Embed;

use Cart;
use CartRule;
use Context;
use Product;

/** The basket of the visitor, as the pages of the shop use it. PrestaShop checks the stock and the prices. */
final class Basket
{
    private const MOST = 99;

    private static function cart(bool $isNeeded): ?Cart
    {
        $context = Context::getContext();
        if ($context->cart->id) {
            return $context->cart;
        }
        if (!$isNeeded) {
            return null;
        }
        $context->cart->add();
        $context->cookie->id_cart = (int) $context->cart->id;
        $context->cookie->write();
        return $context->cart;
    }

    /** @return array{int, int} The product and its version, from an ID such as 12-34. */
    private static function parts(mixed $given): array
    {
        if (!preg_match('/^(\d+)(?:-(\d+))?$/', (string) $given, $found)) {
            throw new Refusal('No such product. Take the productID from readStock.');
        }
        return [(int) $found[1], (int) ($found[2] ?? 0)];
    }

    public static function state(): array
    {
        $context = Context::getContext();
        $money = fn (float $amount) => $context->getCurrentLocale()->formatPrice($amount, $context->currency->iso_code);
        $lines = [];
        $total = 0.0;
        $cart = self::cart(false);
        if ($cart) {
            foreach ($cart->getProducts(true) as $line) {
                $lineID = "{$line['id_product']}-{$line['id_product_attribute']}";
                $productID = (string) $line['id_product'];
                if ((int) $line['id_product_attribute'] > 0) {
                    $productID = $lineID;
                }
                $lines[] = ['lineID' => $lineID, 'productID' => $productID, 'name' => $line['name'], 'choice' => (string) ($line['attributes_small'] ?? ''), 'quantity' => (int) $line['cart_quantity'], 'total' => $money((float) $line['total_wt']), 'image' => $context->link->getImageLink($line['link_rewrite'], $line['id_image'], 'cart_default')];
            }
            $total = (float) $cart->getOrderTotal(true, Cart::BOTH);
        }
        return ['lines' => $lines, 'total' => $money($total), 'cartPage' => $context->link->getPageLink('cart', null, null, ['action' => 'show']), 'checkoutPage' => $context->link->getPageLink('order')];
    }

    private static function change(int $productID, int $versionID, int $quantity, string $way): void
    {
        $product = new Product($productID, false, (int) Context::getContext()->language->id);
        if (!Storefront::isPublic($product) || !$product->available_for_order) {
            throw new Refusal('This product cannot be bought now.');
        }
        if ($versionID === 0 && $product->hasCombinations()) {
            throw new Refusal('This product exists in several versions: ask which one, then use the productID of that version.');
        }
        $done = self::cart(true)->updateQty($quantity, $productID, $versionID, false, $way);
        if ($done === -1) {
            throw new Refusal("The shop sells at least {$product->minimal_quantity} of {$product->name} at a time.");
        }
        if (!$done) {
            throw new Refusal("There are not enough {$product->name} in stock.");
        }
    }

    public static function add(array $body): void
    {
        [$productID, $versionID] = self::parts($body['productID'] ?? '');
        self::change($productID, $versionID, max(1, min(self::MOST, (int) ($body['quantity'] ?? 1))), 'up');
    }

    public static function set(array $body): void
    {
        [$productID, $versionID] = self::parts($body['lineID'] ?? '');
        $quantity = max(0, min(self::MOST, (int) ($body['quantity'] ?? 0)));
        $cart = self::cart(true);
        if ($quantity === 0) {
            $cart->deleteProduct($productID, $versionID);
            CartRule::autoRemoveFromCart();
            return;
        }
        $now = 0;
        foreach ($cart->getProducts(true) as $line) {
            if ((int) $line['id_product'] === $productID && (int) $line['id_product_attribute'] === $versionID) {
                $now = (int) $line['cart_quantity'];
            }
        }
        if ($quantity > $now) {
            self::change($productID, $versionID, $quantity - $now, 'up');
        }
        if ($quantity < $now) {
            self::change($productID, $versionID, $now - $quantity, 'down');
        }
    }

    public static function coupon(array $body): void
    {
        $couponID = (int) CartRule::getIdByCode(trim((string) ($body['code'] ?? '')));
        if ($couponID === 0) {
            throw new Refusal('This code does not exist.');
        }
        $coupon = new CartRule($couponID, (int) Context::getContext()->language->id);
        $problem = $coupon->checkValidity(Context::getContext(), false, true);
        if ($problem) {
            throw new Refusal(Fields::plain((string) $problem));
        }
        self::cart(true)->addCartRule($couponID);
    }
}
