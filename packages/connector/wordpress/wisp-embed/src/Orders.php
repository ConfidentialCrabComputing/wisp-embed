<?php

namespace Wisp\Embed;

use Automattic\WooCommerce\Utilities\OrderUtil;
use WC_Order;

/*
 * The orders of the shop. The Assistant reads what was bought, never by
 * whom: the buyer is only on the card, for the person who approves it.
 * Nothing here takes, gives back or records a payment, or cancels an order.
 */
final class Orders implements Change
{
    public const STATES = ['processing' => 'toShip', 'on-hold' => 'onHold', 'completed' => 'shipped'];

    /** What makes WooCommerce write to the buyer, and the e-mail it then sends. */
    private const MAILS = [
        'shipOrder' => ['woocommerce_order_status_completed', 'WC_Email_Customer_Completed_Order'],
        'draftOrderNote' => ['woocommerce_new_customer_note', 'WC_Email_Customer_Note'],
    ];

    public static function mustHave(string $tool, array $subject): void
    {
        if (!current_user_can('edit_shop_orders') || !current_user_can('edit_shop_order', self::order($subject)->get_id())) {
            throw new Refusal('notAllowed');
        }
    }

    private static function order(array $subject): WC_Order
    {
        $order = wc_get_order((int) ($subject['orderID'] ?? 0));
        if (!$order instanceof WC_Order || $order->get_type() !== 'shop_order') {
            throw new Refusal('This order does not exist. Read the orders.');
        }
        return $order;
    }

    private static function lines(WC_Order $order): string
    {
        return implode(', ', array_map(fn ($item) => "{$item->get_quantity()} × {$item->get_name()}", array_values($order->get_items())));
    }

    /** The lines with what the buyer chose, such as a mount or an engraving. For the person who packs, never for the Assistant. */
    private static function linesToPack(WC_Order $order): string
    {
        $line = function ($item): string {
            $chosen = array_map(fn ($meta) => trim(wp_strip_all_tags("{$meta->display_key}: {$meta->display_value}")), $item->get_formatted_meta_data());
            return implode(', ', ["{$item->get_quantity()} × {$item->get_name()}", ...array_values($chosen)]);
        };
        return implode("\n", array_map($line, array_values($order->get_items())));
    }

    /** One order without its buyer. */
    public static function facts(WC_Order $order): array
    {
        return ['orderID' => (string) $order->get_id(), 'order' => "#{$order->get_order_number()}", 'date' => $order->get_date_created()->date('Y-m-d H:i'), 'state' => self::STATES[$order->get_status()] ?? wc_get_order_status_name($order->get_status()), 'products' => self::lines($order), 'total' => Sale::money($order->get_total())];
    }

    public static function read(array $arguments): array
    {
        self::mustHave('readOrder', $arguments);
        $order = self::order($arguments);
        $delivery = $order->get_shipping_method();
        if ($delivery === '') {
            $delivery = 'None';
        }
        return [...self::facts($order), 'delivery' => $delivery, 'deliveryPrice' => Sale::money($order->get_shipping_total()), 'coupons' => array_values($order->get_coupon_codes())];
    }

    /** Who receives the order and where, for the person only. */
    private static function receiver(WC_Order $order): string
    {
        $address = $order->get_address('shipping');
        if (trim("{$address['address_1']}{$address['city']}") === '') {
            $address = $order->get_address('billing');
        }
        return wp_strip_all_tags(html_entity_decode(WC()->countries->get_formatted_address($address, "\n"), ENT_QUOTES, 'UTF-8'));
    }

    private static function about(WC_Order $order): array
    {
        $about = [['label' => 'Products', 'value' => self::linesToPack($order)], ['label' => 'Total', 'value' => Sale::money($order->get_total())], ['label' => 'Delivery', 'value' => $order->get_shipping_method()], ['label' => 'To', 'value' => self::receiver($order)], ['label' => 'E-mail', 'value' => $order->get_billing_email()]];
        return array_values(array_filter($about, fn (array $line) => $line['value'] !== ''));
    }

    /** Whether WooCommerce writes to the buyer, in words that never name them. */
    private static function told(string $tool, WC_Order $order): string
    {
        [, $class] = self::MAILS[$tool];
        $email = WC()->mailer()->get_emails()[$class] ?? null;
        if ($order->get_billing_email() === '') {
            return 'This order has no e-mail address: tell the buyer yourself.';
        }
        if (!$email || !$email->is_enabled()) {
            return 'WooCommerce does not send this e-mail in your shop: tell the buyer yourself.';
        }
        return "The buyer gets the e-mail “{$email->get_title()}” of WooCommerce.";
    }

    private static function mustWait(WC_Order $order): void
    {
        if ($order->get_status() === 'on-hold') {
            throw new Refusal("Order #{$order->get_order_number()} is on hold, so it waits for a payment. A person changes that on the order.");
        }
        if ($order->get_status() !== 'processing') {
            throw new Refusal("Order #{$order->get_order_number()} does not wait for shipping. Its state: " . wc_get_order_status_name($order->get_status()) . '.');
        }
    }

    public static function prepare(string $tool, array $arguments): array
    {
        $order = self::order($arguments);
        $number = "#{$order->get_order_number()}";
        if ($tool === 'draftOrderNote') {
            $note = self::told($tool, $order) . ' The note also stays on the order, and cannot be taken back.';
            return ['title' => "Note to the buyer of order $number", 'note' => $note, 'about' => self::about($order), 'outcomes' => [['key' => 'send', 'label' => 'Approve and send']], 'fields' => [Fields::make('body', 'Note', 'longText', null, sanitize_textarea_field((string) ($arguments['message'] ?? '')))]];
        }
        self::mustWait($order);
        if ($tool === 'shipOrder') {
            return ['title' => "Ship order $number", 'note' => self::told($tool, $order), 'about' => self::about($order), 'outcomes' => [['key' => 'ship', 'label' => 'Mark as shipped']], 'fields' => []];
        }
        return ['title' => "Put order $number on hold", 'note' => 'It leaves the orders to ship. WooCommerce does not write to the buyer.', 'about' => self::about($order), 'outcomes' => [['key' => 'hold', 'label' => 'Put on hold']], 'fields' => []];
    }

    public static function lock(array $subject): void
    {
        global $wpdb;
        $orderID = (int) ($subject['orderID'] ?? 0);
        $wpdb->get_results($wpdb->prepare("SELECT ID FROM $wpdb->posts WHERE ID = %d FOR UPDATE", $orderID));
        if (OrderUtil::custom_orders_table_usage_is_enabled()) {
            $wpdb->get_results($wpdb->prepare("SELECT id FROM {$wpdb->prefix}wc_orders WHERE id = %d FOR UPDATE", $orderID));
        }
        wp_cache_delete($orderID, 'orders');
        clean_post_cache($orderID);
    }

    public static function fingerprint(string $tool, array $subject): string
    {
        $order = self::order($subject);
        $watched = [$order->get_billing_email()];
        if ($tool !== 'draftOrderNote') {
            $watched = [$order->get_status(), self::lines($order), $order->get_total(), self::receiver($order)];
        }
        return hash('sha256', wp_json_encode([$tool, $order->get_id(), $watched]));
    }

    /** Runs work while the e-mails that this hook sends wait. An e-mail cannot be taken back when storing fails after it. */
    private static function quietly(string $hook, callable $work): void
    {
        $senders = array_filter(['send_transactional_email', 'queue_transactional_email'], fn (string $sender) => remove_action($hook, ['WC_Emails', $sender], 10));
        $work();
        foreach ($senders as $sender) {
            add_action($hook, ['WC_Emails', $sender], 10, 10);
        }
    }

    private static function move(WC_Order $order, string $status, string $why): void
    {
        self::quietly("woocommerce_order_status_{$order->get_status()}_to_$status", fn () => self::quietly("woocommerce_order_status_$status", function () use ($order, $status, $why): void {
            if (!$order->update_status($status, $why, true)) {
                throw new Refusal('WooCommerce did not change this order.');
            }
        }));
    }

    public static function write(string $tool, array $arguments, array $values): array
    {
        $order = self::order($arguments);
        $number = "#{$order->get_order_number()}";
        if ($tool === 'draftOrderNote') {
            self::quietly(self::MAILS[$tool][0], fn () => $order->add_order_note($values['body'], 1, true));
            return ["Note added to order $number", null];
        }
        if ($tool === 'shipOrder') {
            self::move($order, 'completed', 'Shipped. Approved on a Wisp card.');
            return ["Shipped: order $number, " . self::lines($order), null];
        }
        self::move($order, 'on-hold', 'Put on hold. Approved on a Wisp card.');
        return ["Order $number is on hold", ['subject' => ['orderID' => $order->get_id()]]];
    }

    /** Sends the e-mail that waited, and says whether it left. */
    public static function finish(string $tool, array $arguments, array $values, array $applied): string
    {
        if (!isset(self::MAILS[$tool])) {
            return $applied['summary'];
        }
        $order = self::order($arguments);
        $given = [$order->get_id(), $order];
        if ($tool === 'draftOrderNote') {
            $given = [['order_id' => $order->get_id(), 'customer_note' => $values['body']]];
        }
        $left = false;
        $listen = function (bool $sent) use (&$left): void {
            $left = $left || $sent;
        };
        add_action('woocommerce_email_sent', $listen);
        try {
            WC()->mailer();
            do_action(self::MAILS[$tool][0] . '_notification', ...$given);
        } catch (\Throwable $error) {
            wc_get_logger()->error($error->getMessage(), ['source' => 'wisp-embed']);
        }
        remove_action('woocommerce_email_sent', $listen);
        if ($left) {
            return "{$applied['summary']}. The buyer was sent an e-mail";
        }
        return "{$applied['summary']}. No e-mail left: tell the buyer yourself";
    }

    public static function undo(string $tool, array $inverse, string $since): void
    {
        self::move(self::order($inverse['subject']), 'processing', 'No longer on hold. Undone with Wisp.');
    }
}
