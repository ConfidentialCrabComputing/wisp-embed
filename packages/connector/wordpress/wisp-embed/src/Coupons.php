<?php

namespace Wisp\Embed;

use WC_Coupon;

/** The coupons of the shop: read them, create one, end one. */
final class Coupons implements Change
{
    private const SHOWN = 50;
    /** Above this part of an order, a card asks to look twice. */
    private const USUAL_PERCENT = 30;

    public static function mustHave(string $tool, array $subject): void
    {
        if (!current_user_can('edit_shop_coupons') || ($tool === 'proposeCoupon' && !current_user_can('publish_shop_coupons')) || (isset($subject['couponID']) && !current_user_can('edit_shop_coupon', self::coupon($subject)->get_id()))) {
            throw new Refusal('notAllowed');
        }
    }

    private static function coupon(array $subject): WC_Coupon
    {
        $couponID = (int) ($subject['couponID'] ?? 0);
        if ($couponID === 0 || get_post_type($couponID) !== 'shop_coupon' || get_post_status($couponID) === 'trash') {
            throw new Refusal('This coupon does not exist. Read the coupons.');
        }
        return new WC_Coupon($couponID);
    }

    private static function discount(WC_Coupon $coupon): string
    {
        if ($coupon->get_discount_type() === 'percent') {
            return "{$coupon->get_amount()}%";
        }
        $amount = Sale::money($coupon->get_amount());
        if ($coupon->get_discount_type() === 'fixed_product') {
            return "$amount on each product";
        }
        return $amount;
    }

    private static function hasEnded(WC_Coupon $coupon): bool
    {
        $ends = $coupon->get_date_expires('edit');
        return $ends !== null && $ends->getTimestamp() < time();
    }

    private static function works(WC_Coupon $coupon): bool
    {
        $limit = $coupon->get_usage_limit();
        return $coupon->get_status() === 'publish' && !self::hasEnded($coupon) && ($limit === 0 || $coupon->get_usage_count() < $limit);
    }

    /** @param int[] $productIDs */
    private static function names(array $productIDs): string
    {
        return implode(', ', array_map(fn (int $productID) => Shop::name(Shop::productOrVariation($productID)), $productIDs));
    }

    private static function facts(WC_Coupon $coupon): array
    {
        $known = array_filter($coupon->get_product_ids(), fn (int $productID) => wc_get_product($productID) !== false);
        return ['couponID' => (string) $coupon->get_id(), 'code' => $coupon->get_code(), 'discount' => self::discount($coupon), 'ends' => Sale::day($coupon->get_date_expires('edit')?->getTimestamp()), 'minimum' => $coupon->get_minimum_amount(), 'usesAllowed' => $coupon->get_usage_limit(), 'usesPerPerson' => $coupon->get_usage_limit_per_user(), 'used' => $coupon->get_usage_count(), 'onlyFor' => array_map(fn (int $productID) => self::names([$productID]), array_values($known)), 'onlyForSomePeople' => $coupon->get_email_restrictions() !== [], 'works' => self::works($coupon)];
    }

    public static function read(): array
    {
        if (!current_user_can('edit_shop_coupons')) {
            throw new Refusal('notAllowed');
        }
        $found = get_posts(['post_type' => 'shop_coupon', 'post_status' => ['publish', 'draft', 'pending', 'private', 'future'], 'numberposts' => self::SHOWN, 'fields' => 'ids']);
        return ['note' => 'The latest ' . self::SHOWN . ' at most. usesAllowed or usesPerPerson 0 is no limit, and an empty minimum is none.', 'turnedOn' => wc_coupons_enabled(), 'coupons' => array_map(fn (int $couponID) => self::facts(new WC_Coupon($couponID)), $found)];
    }

    private static function code(mixed $given): string
    {
        $code = wc_format_coupon_code(sanitize_text_field((string) $given));
        if ($code === '' || mb_strlen($code) > 40) {
            throw new Refusal('Code: 1 to 40 characters.');
        }
        if (wc_get_coupon_id_by_code($code)) {
            throw new Refusal("A coupon already has the code $code. Choose another one.");
        }
        return $code;
    }

    /** What makes a coupon cost more than people think. */
    private static function warning(bool $isPercent, float $off, string $minimum, bool $hasEnd, bool $hasLimit): string
    {
        $warnings = [];
        if ($isPercent && $off > self::USUAL_PERCENT) {
            $warnings[] = "Check the discount: $off% is far above a usual coupon.";
        }
        if (!$isPercent && $minimum === '') {
            $warnings[] = 'Check this: without a minimum, an order of ' . Sale::money($off) . ' or less costs nothing.';
        }
        if (!$isPercent && $minimum !== '' && $off * 100 > (float) $minimum * self::USUAL_PERCENT) {
            $warnings[] = 'Check the discount: it takes ' . round($off * 100 / (float) $minimum) . '% off the smallest order.';
        }
        if (!$hasEnd && !$hasLimit) {
            $warnings[] = 'With no end and no limit of uses, anyone who gets the code can use it for good.';
        }
        return implode(' ', $warnings);
    }

    private static function times(array $arguments, string $which): int|string
    {
        if (!isset($arguments[$which])) {
            return '';
        }
        return max(1, (int) $arguments[$which]);
    }

    private static function newCoupon(array $arguments): array
    {
        if (!wc_coupons_enabled()) {
            throw new Refusal('This shop has coupons turned off. A person turns them on in WooCommerce, Settings, General.');
        }
        if (isset($arguments['percentOff']) === isset($arguments['amountOff'])) {
            throw new Refusal('Give percentOff or amountOff, one of them.');
        }
        $isPercent = isset($arguments['percentOff']);
        $code = self::code($arguments['code'] ?? '');
        $minimum = Fields::make('minimum', 'Smallest order', 'price', null, '', ['unit' => html_entity_decode(get_woocommerce_currency_symbol()), 'optional' => true]);
        if (isset($arguments['minimum'])) {
            $minimum['value'] = Fields::amount('Smallest order', $arguments['minimum']);
        }
        [$uses, $perPerson] = [self::times($arguments, 'uses'), self::times($arguments, 'usesPerPerson')];
        $ends = Fields::day('ends', 'Last day', null, $arguments['ends'] ?? '');
        self::checkEnd($ends['value']);
        $scope = 'The whole shop';
        if (!empty($arguments['productIDs'])) {
            $scope = self::names(array_map('intval', (array) $arguments['productIDs']));
        }
        if ($isPercent) {
            $off = Fields::make('off', 'Discount', 'number', null, max(1, min(100, (int) $arguments['percentOff'])), ['minimum' => 1, 'maximum' => 100, 'unit' => '%']);
        } else {
            $off = Fields::price('off', 'Discount', null, $arguments['amountOff']);
        }
        $card = [
            'title' => 'New coupon ' . mb_strtoupper($code),
            'note' => trim(self::warning($isPercent, (float) $off['value'], $minimum['value'], $ends['value'] !== '', $uses !== '' || $perPerson !== '') . ' Leave a line empty for no end, no minimum or no limit.'),
            'about' => [['label' => 'Works on', 'value' => $scope]],
            'outcomes' => [['key' => 'create', 'label' => 'Create the coupon']],
            'fields' => [Fields::make('code', 'Code', 'text', null, mb_strtoupper($code)), $off, $minimum, $ends, Fields::make('usesPerPerson', 'Uses for each buyer', 'number', null, $perPerson, ['minimum' => 1, 'maximum' => 1000, 'optional' => true]), Fields::make('uses', 'Uses in all', 'number', null, $uses, ['minimum' => 1, 'maximum' => 100000, 'optional' => true])],
        ];
        if ($isPercent) {
            $card['usual'] = ['field' => 'off', 'most' => self::USUAL_PERCENT, 'text' => 'That is far above a usual coupon. Check the discount.'];
        }
        return $card;
    }

    private static function checkEnd(string $ends): void
    {
        if ($ends !== '' && $ends < wp_date('Y-m-d')) {
            throw new Refusal('The last day of the coupon is already past.');
        }
    }

    public static function prepare(string $tool, array $arguments): array
    {
        if ($tool === 'proposeCoupon') {
            return self::newCoupon($arguments);
        }
        $coupon = self::coupon($arguments);
        $code = mb_strtoupper($coupon->get_code());
        if (self::hasEnded($coupon)) {
            throw new Refusal("The coupon $code has already ended.");
        }
        return ['title' => "End the coupon $code", 'note' => "Nobody can use it any more. It was used {$coupon->get_usage_count()} times, and these orders keep their discount.", 'about' => [['label' => 'Discount', 'value' => self::discount($coupon)]], 'fields' => [], 'outcomes' => [['key' => 'end', 'label' => 'End the coupon']]];
    }

    public static function lock(array $subject): void
    {
        global $wpdb;
        $couponID = (int) ($subject['couponID'] ?? 0);
        $wpdb->get_results($wpdb->prepare("SELECT ID FROM $wpdb->posts WHERE ID = %d FOR UPDATE", $couponID));
        clean_post_cache($couponID);
    }

    public static function fingerprint(string $tool, array $subject): string
    {
        if (!isset($subject['couponID'])) {
            return hash('sha256', $tool);
        }
        $coupon = self::coupon($subject);
        $watched = [$coupon->get_status(), $coupon->get_date_expires('edit')?->getTimestamp()];
        if ($tool === 'proposeCoupon') {
            array_push($watched, $coupon->get_code('edit'), $coupon->get_amount('edit'), $coupon->get_discount_type('edit'), $coupon->get_minimum_amount('edit'), $coupon->get_usage_limit('edit'), $coupon->get_usage_limit_per_user('edit'), $coupon->get_usage_count('edit'), $coupon->get_product_ids('edit'));
        }
        return hash('sha256', wp_json_encode([$tool, $coupon->get_id(), $watched]));
    }

    public static function write(string $tool, array $arguments, array $values): array
    {
        if ($tool === 'endCoupon') {
            $coupon = self::coupon($arguments);
            $before = $coupon->get_date_expires('edit')?->getTimestamp();
            $coupon->set_date_expires(time() - 1);
            $coupon->save();
            return ['Coupon ' . mb_strtoupper($coupon->get_code()) . ' ended', ['subject' => ['couponID' => $coupon->get_id()], 'ends' => $before]];
        }
        self::checkEnd($values['ends']);
        $coupon = new WC_Coupon();
        $coupon->set_code(self::code($values['code']));
        $coupon->set_status('publish');
        $coupon->set_discount_type('fixed_cart');
        if (isset($arguments['percentOff'])) {
            $coupon->set_discount_type('percent');
        }
        $coupon->set_amount((string) $values['off']);
        $coupon->set_minimum_amount($values['minimum']);
        $coupon->set_usage_limit((int) $values['uses']);
        $coupon->set_usage_limit_per_user((int) ($values['usesPerPerson'] ?? 0));
        $coupon->set_product_ids(array_map('intval', (array) ($arguments['productIDs'] ?? [])));
        $period = '';
        if ($values['ends'] !== '') {
            $coupon->set_date_expires("{$values['ends']} 23:59:59");
            $period = " until {$values['ends']}";
        }
        $coupon->save();
        return ['Coupon ' . mb_strtoupper($coupon->get_code()) . ': ' . self::discount($coupon) . $period, ['subject' => ['couponID' => $coupon->get_id()]]];
    }

    public static function finish(string $tool, array $arguments, array $values, array $applied): string
    {
        return $applied['summary'];
    }

    public static function undo(string $tool, array $inverse, string $since): void
    {
        $coupon = self::coupon($inverse['subject']);
        if ($tool === 'proposeCoupon') {
            $coupon->delete(false);
            return;
        }
        $coupon->set_date_expires($inverse['ends']);
        $coupon->save();
    }
}
