<?php

namespace Wisp\Embed;

use CartRule;
use Configuration;
use Context;
use Order;
use OrderHistory;
use OrderState;
use Product;
use SpecificPrice;
use StockAvailable;
use Validate;

/*
 * The everyday actions of a PrestaShop, declared like those of any other
 * module so that the engine makes their tools and their cards. Each one
 * asks for the right that PrestaShop itself asks for on its screen.
 */
final class ShopActions
{
    private const SOURCE = 'Shop';
    private const MOST = 50;

    /** @var array<string, Action> */
    private array $actions = [];

    /** @return array<string, Action> */
    public static function all(): array
    {
        $list = new self();
        $list->products();
        $list->orders();
        $list->coupons();
        return $list->actions;
    }

    private function add(string $name, string $label, string $about, array $properties, array $required, bool $isRead, string $screen, string $right, callable $run, ?callable $undo = null, bool $isFinal = false, string $thing = ''): void
    {
        $back = null;
        if ($undo) {
            $back = \Closure::fromCallable($undo);
        }
        $this->actions["shop/$name"] = new Action("shop/$name", $label, $about, self::SOURCE, ['type' => 'object', 'properties' => $properties, 'required' => $required], $isRead, \Closure::fromCallable($run), fn (array $input) => Rights::may($screen, $right), $back, false, $isFinal, $thing);
    }

    private static function language(): int
    {
        return (int) Configuration::get('PS_LANG_DEFAULT');
    }

    private static function money(float $amount): string
    {
        return Context::getContext()->getCurrentLocale()->formatPrice($amount, Context::getContext()->currency->iso_code);
    }

    private static function day(mixed $given): string
    {
        $day = \DateTimeImmutable::createFromFormat('!Y-m-d', (string) $given);
        if (!$day || $day->format('Y-m-d') !== $given || $given < date('Y-m-d')) {
            throw new Refusal('Write the last day as 2027-01-31, and not in the past.');
        }
        return $given;
    }

    private function products(): void
    {
        $id = ['type' => 'integer', 'minimum' => 1, 'description' => 'The id of the product, from products-query'];
        $price = ['type' => 'number', 'description' => 'As the site shows it, tax included, before any sale'];
        $this->add('products-query', 'Find products', 'Finds products by words of their name or reference: price, stock, whether they are on the site, sold over 30 days. Without words, the ones with the least stock come first.', ['search' => ['type' => 'string']], [], true, 'AdminProducts', 'READ', [self::class, 'find']);
        $this->add('product-get', 'Read a product', 'Reads one product: name, reference, price, sale, stock, text, versions and address.', ['id' => $id], ['id'], true, 'AdminProducts', 'READ', fn (array $input) => self::facts(self::product($input['id'])));
        $this->add('product-update', 'Change a product', 'Changes the name, the regular price, the short text of a product, or whether the site shows it.', ['id' => $id, 'name' => ['type' => 'string', 'maxLength' => 128], 'price' => $price, 'short_text' => ['type' => 'string', 'maxLength' => 800], 'on_site' => ['type' => 'boolean', 'title' => 'On the site']], ['id'], false, 'AdminProducts', 'UPDATE', [self::class, 'update']);
        $stock = ['type' => 'integer', 'minimum' => 0, 'maximum' => 99999, 'title' => 'In stock'];
        $version = ['type' => 'integer', 'description' => 'From the versions that product-get gives'];
        $this->add('product-update-stock', 'Correct the stock', 'Corrects how many of a product are in stock, after a count or a delivery. For a product with versions, use version-update-stock.', ['id' => $id, 'stock' => $stock], ['id', 'stock'], false, 'AdminProducts', 'UPDATE', [self::class, 'stock'], null, false, 'product');
        $this->add('version-get', 'Read a version', 'Reads one version of a product, such as one size: its name and its stock.', ['id' => $id, 'version_id' => $version], ['id', 'version_id'], true, 'AdminProducts', 'READ', [self::class, 'version']);
        $this->add('version-update-stock', 'Correct the stock of a version', 'Corrects how many of one version of a product are in stock, such as one size.', ['id' => $id, 'version_id' => $version, 'stock' => $stock], ['id', 'version_id', 'stock'], false, 'AdminProducts', 'UPDATE', [self::class, 'stock'], null, false, 'version');
        $this->add('product-sale-create', 'Put on sale', 'Puts a product on sale: the site crosses out its regular price.', ['id' => $id, 'percent_off' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 90, 'title' => 'Percent off'], 'last_day' => ['type' => 'string', 'format' => 'date', 'title' => 'Last day']], ['id', 'percent_off'], false, 'AdminProducts', 'UPDATE', [self::class, 'sale'], fn (array $input, array $made) => ['shop/product-sale-end', ['id' => $input['id'], 'sale_id' => $made['sale_id']]]);
        $this->add('product-sale-end', 'End a sale', 'Ends one sale of a product, which goes back to its regular price.', ['id' => $id, 'sale_id' => ['type' => 'integer', 'description' => 'From the sales that product-get gives']], ['id', 'sale_id'], false, 'AdminProducts', 'UPDATE', [self::class, 'endSale']);
    }

    private static function product(mixed $productID): Product
    {
        $product = new Product((int) $productID);
        if (!Validate::isLoadedObject($product)) {
            throw new Refusal('This product does not exist. Find it with products-query.');
        }
        return $product;
    }

    public static function find(array $input): array
    {
        $language = self::language();
        $where = '';
        foreach (array_filter(explode(' ', trim((string) ($input['search'] ?? '')))) as $word) {
            $where .= " AND (l.name LIKE '%" . pSQL($word) . "%' OR p.reference LIKE '%" . pSQL($word) . "%')";
        }
        $prefix = _DB_PREFIX_;
        $shopID = (int) Context::getContext()->shop->id;
        $rows = Store::rows("SELECT p.id_product AS id, l.name, p.reference, s.active, COALESCE(q.quantity, 0) AS stock, COALESCE((SELECT SUM(d.product_quantity) FROM {$prefix}order_detail d JOIN {$prefix}orders o ON o.id_order = d.id_order WHERE d.product_id = p.id_product AND o.valid = 1 AND o.date_add > DATE_SUB(NOW(), INTERVAL 30 DAY)), 0) AS sold FROM {$prefix}product p JOIN {$prefix}product_shop s ON s.id_product = p.id_product AND s.id_shop = $shopID JOIN {$prefix}product_lang l ON l.id_product = p.id_product AND l.id_lang = $language AND l.id_shop = $shopID LEFT JOIN {$prefix}stock_available q ON q.id_product = p.id_product AND q.id_product_attribute = 0 WHERE p.state = 1 $where ORDER BY stock, l.name LIMIT " . self::MOST);
        return ['products' => array_map(fn (array $row) => ['id' => (int) $row['id'], 'name' => $row['name'], 'reference' => $row['reference'], 'price' => self::regular((int) $row['id']), 'stock' => (int) $row['stock'], 'sold_last_30_days' => (int) $row['sold'], 'on_site' => (bool) $row['active']], $rows)];
    }

    private static function regular(int $productID): float
    {
        return round((float) Product::getPriceStatic($productID, true, null, 6, null, false, false), 2);
    }

    /** PrestaShop remembers prices for the whole request, and a change is read again right after it. */
    private static function forgetPrices(): void
    {
        Product::flushPriceCache();
        SpecificPrice::flushCache();
    }

    private static function facts(Product $product): array
    {
        self::forgetPrices();
        $language = self::language();
        $sales = array_filter(SpecificPrice::getByProductId((int) $product->id), fn (array $sale) => $sale['reduction_type'] === 'percentage' && (float) $sale['reduction'] > 0);
        return [
            'id' => (int) $product->id,
            'name' => $product->name[$language],
            'reference' => $product->reference,
            'price' => self::regular((int) $product->id),
            'price_now' => round((float) Product::getPriceStatic((int) $product->id, true), 2),
            'sales' => array_map(fn (array $sale) => ['sale_id' => (int) $sale['id_specific_price'], 'percent_off' => (int) round($sale['reduction'] * 100), 'last_day' => str_replace('0000-00-00', '', substr((string) $sale['to'], 0, 10))], array_values($sales)),
            'stock' => StockAvailable::getQuantityAvailableByProduct((int) $product->id, 0),
            'on_site' => (bool) $product->active,
            'short_text' => Fields::plain((string) $product->description_short[$language]),
            'text' => mb_substr(Fields::plain((string) $product->description[$language]), 0, 3000),
            'versions' => array_map(fn (array $version) => ['version_id' => (int) $version['id_product_attribute'], 'name' => $version['attribute_designation'] ?? '', 'stock' => StockAvailable::getQuantityAvailableByProduct((int) $product->id, (int) $version['id_product_attribute'])], array_filter((array) $product->getAttributesResume($language), 'is_array')),
            'address' => Context::getContext()->link->getProductLink($product),
        ];
    }

    public static function update(array $input): array
    {
        $product = self::product($input['id']);
        $language = self::language();
        if (isset($input['name'])) {
            $product->name[$language] = $input['name'];
        }
        if (isset($input['short_text'])) {
            $product->description_short[$language] = '<p>' . nl2br(htmlspecialchars($input['short_text'])) . '</p>';
        }
        if (isset($input['price'])) {
            if ((float) $input['price'] <= 0) {
                throw new Refusal('Price: write an amount above 0.');
            }
            $product->price = round((float) $input['price'] / (1 + (float) $product->getTaxesRate() / 100), 6);
        }
        if (isset($input['on_site'])) {
            $product->active = $input['on_site'];
        }
        $wrong = $product->validateFields(false, true);
        if ($wrong !== true) {
            throw new Refusal(Fields::plain((string) $wrong));
        }
        self::saved($product->update());
        return self::facts(self::product($input['id']));
    }

    private static function saved(bool $isSaved): void
    {
        if (!$isSaved) {
            throw new Refusal('PrestaShop did not keep this change.');
        }
    }

    public static function version(array $input): array
    {
        $facts = self::facts(self::product($input['id']));
        foreach ($facts['versions'] as $version) {
            if ($version['version_id'] === (int) $input['version_id']) {
                return ['id' => $facts['id'], 'name' => "{$facts['name']}, {$version['name']}", 'stock' => $version['stock']];
            }
        }
        throw new Refusal('This version does not exist. Read the product with product-get.');
    }

    public static function stock(array $input): array
    {
        $product = self::product($input['id']);
        $versionID = (int) ($input['version_id'] ?? 0);
        if ($versionID === 0 && $product->hasCombinations()) {
            throw new Refusal('This product has versions, each with its own stock. Read it with product-get, then use version-update-stock.');
        }
        StockAvailable::setQuantity((int) $product->id, $versionID, (int) $input['stock']);
        return ['id' => (int) $product->id, 'stock' => StockAvailable::getQuantityAvailableByProduct((int) $product->id, $versionID)];
    }

    public static function sale(array $input): array
    {
        $product = self::product($input['id']);
        $sale = new SpecificPrice();
        $sale->id_product = (int) $product->id;
        $sale->id_shop = (int) Context::getContext()->shop->id;
        $sale->id_product_attribute = $sale->id_currency = $sale->id_country = $sale->id_group = $sale->id_customer = $sale->id_cart = $sale->id_shop_group = 0;
        $sale->price = -1;
        $sale->from_quantity = 1;
        $sale->reduction = (int) $input['percent_off'] / 100;
        $sale->reduction_tax = 1;
        $sale->reduction_type = 'percentage';
        $sale->from = '0000-00-00 00:00:00';
        $sale->to = '0000-00-00 00:00:00';
        if (($input['last_day'] ?? '') !== '') {
            $sale->to = self::day($input['last_day']) . ' 23:59:59';
        }
        self::saved($sale->add());
        return ['sale_id' => (int) $sale->id];
    }

    public static function endSale(array $input): array
    {
        $sale = new SpecificPrice((int) $input['sale_id']);
        if (!Validate::isLoadedObject($sale) || (int) $sale->id_product !== (int) $input['id']) {
            throw new Refusal('This sale does not exist any more.');
        }
        self::saved($sale->delete());
        return ['id' => (int) $input['id']];
    }

    private function orders(): void
    {
        $id = ['type' => 'integer', 'minimum' => 1, 'description' => 'The id of the order, from orders-query'];
        $states = array_column(OrderState::getOrderStates(self::language()), 'name');
        $state = ['type' => 'string', 'enum' => $states];
        $this->add('orders-query', 'Find orders', 'Finds the latest orders, or only those in one state: date, state, total and products, without who bought.', ['state' => $state], [], true, 'AdminOrders', 'READ', [self::class, 'findOrders']);
        $this->add('order-get', 'Read an order', 'Reads one order: products, state, total and delivery.', ['id' => $id], ['id'], true, 'AdminOrders', 'READ', fn (array $input) => self::order(self::orderOf($input['id'])));
        $this->add('order-update-state', 'Move an order on', 'Puts an order in another state, such as shipped. PrestaShop writes to the buyer when that state says so.', ['id' => $id, 'state' => $state], ['id', 'state'], false, 'AdminOrders', 'UPDATE', [self::class, 'moveOrder'], null, true);
    }

    private static function orderOf(mixed $orderID): Order
    {
        $order = new Order((int) $orderID, self::language());
        if (!Validate::isLoadedObject($order)) {
            throw new Refusal('This order does not exist. Find it with orders-query.');
        }
        return $order;
    }

    private static function order(Order $order): array
    {
        $state = $order->getCurrentStateFull(self::language());
        $customer = $order->getCustomer();
        $products = array_map(fn (array $line) => "{$line['product_quantity']} × {$line['product_name']}", array_values($order->getProducts()));
        return ['id' => (int) $order->id, 'number' => $order->reference, 'date' => $order->date_add, 'state' => $state['name'] ?? '', 'total' => self::money((float) $order->total_paid_tax_incl), 'products' => $products, 'payment' => $order->payment, 'customer' => ['firstname' => $customer->firstname, 'lastname' => $customer->lastname]];
    }

    public static function findOrders(array $input): array
    {
        $where = '';
        foreach (OrderState::getOrderStates(self::language()) as $state) {
            if (isset($input['state']) && $state['name'] === $input['state']) {
                $where = 'WHERE current_state = ' . (int) $state['id_order_state'];
            }
        }
        $rows = Store::rows('SELECT id_order FROM ' . _DB_PREFIX_ . "orders $where ORDER BY id_order DESC LIMIT 25");
        return ['orders' => array_map(fn (array $row) => self::order(self::orderOf($row['id_order'])), $rows)];
    }

    public static function moveOrder(array $input): array
    {
        $order = self::orderOf($input['id']);
        $states = array_column(OrderState::getOrderStates(self::language()), 'id_order_state', 'name');
        $stateID = (int) ($states[$input['state']] ?? 0);
        if ($stateID === 0 || $stateID === (int) $order->current_state) {
            throw new Refusal('The order is already in this state, or the state does not exist.');
        }
        $history = new OrderHistory();
        $history->id_order = (int) $order->id;
        $history->id_employee = (int) Context::getContext()->employee->id;
        $history->changeIdOrderState($stateID, $order, !$order->hasInvoice());
        self::saved($history->addWithemail(true));
        return self::order(self::orderOf($input['id']));
    }

    private function coupons(): void
    {
        $this->add('coupons-query', 'Read the promo codes', 'Reads the promo codes: discount, end, how many are left and whether each still works.', [], [], true, 'AdminCartRules', 'READ', [self::class, 'findCoupons']);
        $this->add('coupon-create', 'Create a promo code', 'Creates a promo code. Give percent_off or amount_off, not both. Without uses, 1000 people can use it, once each.', ['code' => ['type' => 'string', 'minLength' => 3, 'maxLength' => 40], 'percent_off' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 90, 'title' => 'Percent off'], 'amount_off' => ['type' => 'number', 'title' => 'Amount off, tax included'], 'last_day' => ['type' => 'string', 'format' => 'date', 'title' => 'Last day'], 'uses' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 100000, 'title' => 'Uses in all'], 'uses_per_person' => ['type' => 'integer', 'minimum' => 1, 'maximum' => 1000, 'title' => 'Uses for each buyer']], ['code', 'last_day'], false, 'AdminCartRules', 'CREATE', [self::class, 'coupon'], fn (array $input, array $made) => ['shop/coupon-discard', ['id' => $made['id']]]);
        $this->add('coupon-discard', 'Throw away a promo code', 'Removes a promo code that nobody used yet. Stop a used one with coupon-update.', ['id' => ['type' => 'integer', 'description' => 'From coupons-query']], ['id'], false, 'AdminCartRules', 'DELETE', [self::class, 'discardCoupon'], null, true);
        $this->add('coupon-get', 'Read a promo code', 'Reads one promo code.', ['id' => ['type' => 'integer']], ['id'], true, 'AdminCartRules', 'READ', fn (array $input) => self::couponFacts(self::couponOf($input['id'])));
        $this->add('coupon-update', 'Stop or restart a promo code', 'Stops a promo code, or lets it work again.', ['id' => ['type' => 'integer', 'description' => 'From coupons-query'], 'works' => ['type' => 'boolean']], ['id', 'works'], false, 'AdminCartRules', 'UPDATE', [self::class, 'switchCoupon']);
    }

    private static function couponOf(mixed $couponID): CartRule
    {
        $coupon = new CartRule((int) $couponID, self::language());
        if (!Validate::isLoadedObject($coupon)) {
            throw new Refusal('This promo code does not exist. Read them with coupons-query.');
        }
        return $coupon;
    }

    private static function couponFacts(CartRule $coupon): array
    {
        $discount = (float) $coupon->reduction_percent . '%';
        if ((float) $coupon->reduction_amount > 0) {
            $discount = self::money((float) $coupon->reduction_amount);
        }
        return ['id' => (int) $coupon->id, 'code' => $coupon->code, 'discount' => $discount, 'last_day' => substr((string) $coupon->date_to, 0, 10), 'left' => (int) $coupon->quantity, 'works' => (bool) $coupon->active];
    }

    public static function findCoupons(array $input): array
    {
        $rows = Store::rows('SELECT id_cart_rule FROM ' . _DB_PREFIX_ . "cart_rule WHERE code <> '' ORDER BY id_cart_rule DESC LIMIT " . self::MOST);
        return ['coupons' => array_map(fn (array $row) => self::couponFacts(self::couponOf($row['id_cart_rule'])), $rows)];
    }

    public static function coupon(array $input): array
    {
        if (isset($input['percent_off']) === isset($input['amount_off'])) {
            throw new Refusal('Give percent_off or amount_off, one of them.');
        }
        if (CartRule::cartRuleExists($input['code'])) {
            throw new Refusal('Another promo code already has these letters.');
        }
        $coupon = new CartRule();
        foreach (\Language::getIDs(false) as $languageID) {
            $coupon->name[$languageID] = $input['code'];
        }
        $coupon->code = strtoupper($input['code']);
        $coupon->date_from = date('Y-m-d H:i:s');
        $coupon->date_to = self::day($input['last_day']) . ' 23:59:59';
        $coupon->quantity = (int) ($input['uses'] ?? 1000);
        $coupon->quantity_per_user = (int) ($input['uses_per_person'] ?? 1);
        $coupon->reduction_percent = (float) ($input['percent_off'] ?? 0);
        $coupon->reduction_amount = (float) ($input['amount_off'] ?? 0);
        $coupon->reduction_tax = true;
        $coupon->reduction_currency = (int) Configuration::get('PS_CURRENCY_DEFAULT');
        $coupon->active = true;
        self::saved($coupon->add());
        return self::couponFacts($coupon);
    }

    public static function discardCoupon(array $input): array
    {
        $coupon = new CartRule((int) $input['id']);
        self::couponOf($input['id']);
        if (Store::rows('SELECT id_order FROM ' . _DB_PREFIX_ . 'order_cart_rule WHERE id_cart_rule = ' . (int) $coupon->id . ' LIMIT 1')) {
            throw new Refusal('Someone already used this promo code. Stop it instead.');
        }
        self::saved($coupon->delete());
        return ['id' => (int) $input['id']];
    }

    public static function switchCoupon(array $input): array
    {
        $coupon = new CartRule((int) $input['id']);
        self::couponOf($input['id']);
        $coupon->active = $input['works'];
        self::saved($coupon->update());
        return self::couponFacts(self::couponOf($input['id']));
    }
}
