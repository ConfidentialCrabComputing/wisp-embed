<?php

namespace Wisp\Embed;

use WC_Product;

/** The sale of one product: what its card shows, what is refused, and how it is written and taken back. */
final class Sale
{
    /** @return array{regular: string, sale: string, starts: ?int, ends: ?int} */
    public static function of(WC_Product $product): array
    {
        return ['regular' => $product->get_regular_price('edit'), 'sale' => $product->get_sale_price('edit'), 'starts' => $product->get_date_on_sale_from('edit')?->getTimestamp(), 'ends' => $product->get_date_on_sale_to('edit')?->getTimestamp()];
    }

    public static function day(?int $time): ?string
    {
        if ($time === null) {
            return null;
        }
        return wp_date('Y-m-d', $time);
    }

    public static function money(float|string $amount): string
    {
        return html_entity_decode(wp_strip_all_tags(wc_price((float) $amount)), ENT_QUOTES, 'UTF-8');
    }

    private static function isSamePrice(WC_Product $product, string $regular, string $sale): bool
    {
        $now = self::of($product);
        return $now['sale'] !== '' && (float) $now['regular'] === (float) $regular && (float) $now['sale'] === (float) $sale;
    }

    private static function isEuropean(): bool
    {
        $countries = WC()->countries;
        return in_array($countries->get_base_country(), $countries->get_european_union_countries(), true);
    }

    /** Whether the shop may cross out this price: in the European Union, only when nobody could pay less in the last 30 days. */
    public static function mayCrossOut(WC_Product $product, string $regular): bool
    {
        return !self::isEuropean() || (float) $regular <= Prices::lowest($product)['price'];
    }

    /** What the person should know before approving, first of all the price that the law lets a shop cross out. */
    public static function note(WC_Product $product, string $regular, string $sale): string
    {
        if (self::isSamePrice($product, $regular, $sale)) {
            return 'Only the dates change. Both prices stay.';
        }
        if (!self::isEuropean()) {
            return '';
        }
        ['price' => $lowest, 'knownSince' => $knownSince] = Prices::lowest($product);
        $rule = 'Lowest price of the last 30 days: ' . self::money($lowest) . '.';
        if ((float) $regular > $lowest) {
            $rule = 'Check before you approve: in the European Union, the crossed-out price must be the lowest of the last 30 days. That is ' . self::money($lowest) . ', and this card crosses out ' . self::money($regular) . '.';
            if ((float) $sale >= $lowest) {
                $rule .= ' No price can be crossed out for this sale: it is not below that one. A lower sale price can.';
            }
        }
        if ($knownSince) {
            $rule .= " Prices before $knownSince are not known here.";
        }
        return $rule;
    }

    /** Raising a price and crossing it out the same day is what the law forbids, so doing it takes a deliberate second choice. The first choice never goes below the regular price of today, which would stay after the sale. */
    public static function outcomes(WC_Product $product, string $regular, string $sale): array
    {
        $lowest = Prices::lowest($product)['price'];
        if (self::mayCrossOut($product, $regular) || self::isSamePrice($product, $regular, $sale)) {
            return [];
        }
        $asIs = ['key' => 'asIs', 'label' => 'Start it with my regular price anyway'];
        if ((float) $sale >= $lowest || $lowest < (float) $product->get_regular_price('edit')) {
            return [$asIs];
        }
        return [['key' => 'lawful', 'label' => 'Start the sale, regular price ' . self::money($lowest)], $asIs];
    }

    /** The values as the person chose them: with lawful, the regular price goes back to the lowest one. */
    public static function agreed(WC_Product $product, array $values): array
    {
        if (($values['outcome'] ?? '') === 'lawful') {
            $values['asked'] = $values['regularPrice'];
            $values['regularPrice'] = wc_format_decimal(min((float) $values['regularPrice'], Prices::lowest($product)['price']));
        }
        return $values;
    }

    /** A regular price at or below the sale price would end the sale without saying so. */
    public static function checkPrice(WC_Product $product, string $price): void
    {
        $sale = $product->get_sale_price('edit');
        if ($sale !== '' && (float) $price <= (float) $sale) {
            throw new Refusal(Shop::name($product) . ' has a sale price of ' . self::money($sale) . '. End the sale first, or choose a higher regular price.');
        }
    }

    public static function check(array $values): void
    {
        if ((float) $values['salePrice'] >= (float) $values['regularPrice']) {
            throw new Refusal('The sale price must be below the regular price.');
        }
        self::checkDates($values);
    }

    public static function checkDates(array $values): void
    {
        if ($values['ends'] === '') {
            return;
        }
        if ($values['ends'] < wp_date('Y-m-d') || $values['ends'] < $values['starts']) {
            throw new Refusal('The end of the sale is already past, or before its start.');
        }
    }

    /** When a sale runs, in words. One that starts today or before starts now. */
    public static function period(array $values): string
    {
        $period = '';
        if ($values['starts'] > wp_date('Y-m-d')) {
            $period .= " from {$values['starts']}";
        }
        if ($values['ends'] !== '') {
            $period .= " until {$values['ends']}";
        }
        return $period;
    }

    public static function write(WC_Product $product, array $values): string
    {
        [$starts, $ends] = [null, null];
        if ($values['starts'] > wp_date('Y-m-d')) {
            $starts = "{$values['starts']} 00:00:00";
        }
        if ($values['ends'] !== '') {
            $ends = "{$values['ends']} 23:59:59";
        }
        self::put($product, ['regular' => $values['regularPrice'], 'sale' => $values['salePrice'], 'starts' => $starts, 'ends' => $ends]);
        return 'Sale on ' . Shop::name($product) . ': ' . self::money($values['salePrice']) . ' instead of ' . self::money($values['regularPrice']) . self::period($values) . self::notRaised($values);
    }

    /** Says what the lawful choice left out, so that nobody thinks the regular price went up. */
    private static function notRaised(array $values): string
    {
        if ((float) ($values['asked'] ?? 0) <= (float) $values['regularPrice']) {
            return '';
        }
        return '. The regular price did not go to ' . self::money($values['asked']) . ': raise it once the sale is over';
    }

    public static function end(WC_Product $product): string
    {
        self::put($product, ['regular' => $product->get_regular_price('edit'), 'sale' => '', 'starts' => null, 'ends' => null]);
        return 'Sale on ' . Shop::name($product) . ' ended';
    }

    public static function put(WC_Product $product, array $sale): void
    {
        $product->set_regular_price($sale['regular']);
        $product->set_sale_price($sale['sale']);
        $product->set_date_on_sale_from($sale['starts']);
        $product->set_date_on_sale_to($sale['ends']);
        $product->save();
    }
}
