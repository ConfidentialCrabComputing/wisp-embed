<?php

namespace Wisp\Embed;

use Automattic\WooCommerce\Utilities\OrderUtil;

/** The Wisp page of the back office, and the staff Assistant on every page of it. */
final class Admin
{
    private const PAGE = 'wisp-embed';
    /** Connecting and disconnecting change what the whole shop shows, so they are for its owner. */
    private const OWN = 'manage_options';

    /** The screens that show what a card can change. */
    private const SHOWN = ['product', 'shop_order', 'shop_coupon'];

    private static string $assets = '';

    public static function register(string $directory): void
    {
        self::$assets = $directory . 'assets/';
        add_action('admin_menu', [self::class, 'menu']);
        add_action('admin_enqueue_scripts', [self::class, 'scripts']);
        add_filter('removable_query_args', fn (array $names): array => [...$names, 'wispNotice']);
        add_action('admin_head', [self::class, 'room']);
        foreach (['Connect' => 'connect', 'Disconnect' => 'disconnect', 'TurnOff' => 'turnOff', 'Send' => 'send', 'Undo' => 'undo', 'Called' => 'called', 'Welcome' => 'welcomed', 'Show' => 'showIt', 'Hide' => 'hideIt', 'Actions' => 'chooseActions'] as $name => $method) {
            add_action("admin_post_wisp$name", [self::class, $method]);
        }
    }

    public static function menu(): void
    {
        $hook = add_menu_page('Wisp', 'Wisp', self::seeRight(), self::PAGE, [self::class, 'page'], 'dashicons-format-chat', 56);
        add_action("load-$hook", [self::class, 'arrive']);
    }

    private static function seeRight(): string
    {
        if (Site::isShop()) {
            return 'edit_others_products';
        }
        return 'edit_others_posts';
    }

    /** What the texts call it. */
    private static function place(): string
    {
        if (Site::isShop()) {
            return 'shop';
        }
        return 'site';
    }

    private static function address(array $more = []): string
    {
        return add_query_arg($more, admin_url('admin.php?page=' . self::PAGE));
    }

    /** Ends the connection when the Console sends the person back here. */
    public static function arrive(): void
    {
        if (!isset($_GET['state']) || !current_user_can(self::OWN)) {
            return;
        }
        if (isset($_GET['disconnected'])) {
            $notice = 'leaveFailed';
            if (Connection::left(sanitize_text_field(wp_unslash($_GET['state'])))) {
                $notice = 'left';
            }
            wp_safe_redirect(self::address(['wispNotice' => $notice]));
            exit;
        }
        if (!Connection::finish(get_current_user_id(), array_map('sanitize_text_field', wp_unslash($_GET)))) {
            wp_safe_redirect(self::address(['wispNotice' => 'connectFailed']));
            exit;
        }
        if (Connection::isShown()) {
            wp_safe_redirect(self::address(['wispNotice' => 'connected']));
            exit;
        }
        wp_safe_redirect(home_url('/'));
        exit;
    }

    private static function allowed(string $action, string $capability = ''): void
    {
        check_admin_referer($action);
        if ($capability === '') {
            $capability = Site::manageRight();
        }
        if (!current_user_can($capability)) {
            wp_die(esc_html__('Your role does not allow this.', 'wisp-embed'), 403);
        }
    }

    public static function connect(): void
    {
        self::allowed('wispConnect', self::OWN);
        Store::install();
        wp_redirect(Connection::begin(get_current_user_id()));
        exit;
    }

    public static function disconnect(): void
    {
        self::allowed('wispDisconnect', self::OWN);
        Connection::leave();
        wp_redirect(Connection::leavingAddress());
        exit;
    }

    /** For the day the Console cannot be reached: everything stops here, and the page keeps saying that one step is left. */
    public static function turnOff(): void
    {
        self::allowed('wispTurnOff', self::OWN);
        Connection::leave();
        Connection::forget();
        wp_safe_redirect(self::address());
        exit;
    }

    public static function chooseActions(): void
    {
        self::allowed('wispActions', self::OWN);
        Actions::choose(array_map('sanitize_text_field', array_map('strval', (array) wp_unslash($_POST['on'] ?? []))));
        wp_safe_redirect(self::address(['wispNotice' => 'actionsSaved']));
        exit;
    }

    public static function showIt(): void
    {
        self::allowed('wispShow');
        Connection::show(true);
        wp_safe_redirect(self::address(['wispNotice' => 'shown']));
        exit;
    }

    public static function hideIt(): void
    {
        self::allowed('wispHide');
        Connection::show(false);
        wp_safe_redirect(self::address(['wispNotice' => 'hidden']));
        exit;
    }

    public static function welcomed(): void
    {
        self::allowed('wispWelcome');
        delete_option('wispWelcome');
        wp_safe_redirect(self::address());
        exit;
    }

    public static function send(): void
    {
        self::allowed('wispSend', 'edit_shop_orders');
        $more = ['wispNotice' => 'sendFailed'];
        try {
            $result = Visitors::send(sanitize_text_field(wp_unslash($_POST['messageID'] ?? '')));
            set_transient('wispSent' . get_current_user_id(), $result, 10 * MINUTE_IN_SECONDS);
            $more = ['wispNotice' => 'sent'];
        } catch (Refusal $refusal) {
            set_transient('wispRefused' . get_current_user_id(), $refusal->getMessage(), MINUTE_IN_SECONDS);
        }
        wp_safe_redirect(self::address($more));
        exit;
    }

    public static function called(): void
    {
        self::allowed('wispCalled', 'edit_shop_orders');
        Visitors::called(sanitize_text_field(wp_unslash($_POST['requestID'] ?? '')));
        wp_safe_redirect(self::address());
        exit;
    }

    public static function undo(): void
    {
        self::allowed('wispUndo', self::seeRight());
        $notice = 'undone';
        try {
            Proposals::undo(sanitize_text_field(wp_unslash($_POST['entryID'] ?? '')));
        } catch (Refusal) {
            $notice = 'undoFailed';
        }
        wp_safe_redirect(self::address(['wispNotice' => $notice]));
        exit;
    }

    public static function scripts(): void
    {
        $connection = Connection::current();
        if (!$connection || !Routes::maySee()) {
            return;
        }
        $language = 'en';
        if (str_starts_with(get_user_locale(), 'fr')) {
            $language = 'fr';
        }
        $screen = get_current_screen();
        $showsProducts = $screen && (in_array($screen->post_type, self::SHOWN, true) || $screen->id === 'toplevel_page_' . self::PAGE);
        $pack = 'wordpress';
        if (Site::isShop()) {
            $pack = 'woocommerce';
        }
        $settings = ['pack' => $pack, 'showsProducts' => $showsProducts, 'screens' => self::screens(), 'screen' => self::describe($screen), 'base' => untrailingslashit(rest_url('wisp/v1')), 'nonce' => wp_create_nonce('wp_rest'), 'serviceURL' => WISP_EMBED_SERVICE, 'assistantID' => $connection['staffAssistantID'], 'locale' => $language];
        wp_enqueue_script('wisp-embed-staff', self::$assets . 'staff.js', [], VERSION, ['in_footer' => true]);
        wp_add_inline_script('wisp-embed-staff', 'window.wispStaff = ' . wp_json_encode($settings, JSON_HEX_TAG | JSON_HEX_AMP) . ';', 'before');
    }

    /** Keeps the room of an open assistant from the first moment, so that the page does not move when it comes back. */
    public static function room(): void
    {
        if (!Connection::current()) {
            return;
        }
        echo '<style>@media (min-width: 1100px) { .wispStaffOpen #wpcontent { margin-right: 360px; } } @media (min-width: 1500px) { .wispStaffOpen #wpcontent { margin-right: 410px; } }</style>';
        echo '<script>try { document.documentElement.classList.toggle("wispStaffOpen", sessionStorage.getItem("wispStaffOpen") !== null && matchMedia("(min-width: 1100px)").matches); } catch {}</script>';
    }

    /** The address of each screen that this person may open. The ones of a product and of an order end where the ID goes. */
    private static function screens(): array
    {
        $screens = ['pages' => admin_url('edit.php?post_type=page'), 'articles' => admin_url('edit.php'), 'page' => admin_url('post.php?action=edit&post='), 'comments' => admin_url('edit-comments.php'), 'wisp' => self::address()];
        if (!Site::isShop()) {
            return $screens;
        }
        $screens += ['products' => admin_url('edit.php?post_type=product'), 'product' => admin_url('post.php?action=edit&post=')];
        if (current_user_can('edit_shop_orders')) {
            $screens += ['orders' => admin_url('edit.php?post_type=shop_order'), 'order' => admin_url('post.php?action=edit&post=')];
            if (OrderUtil::custom_orders_table_usage_is_enabled()) {
                $screens = [...$screens, 'orders' => admin_url('admin.php?page=wc-orders'), 'order' => admin_url('admin.php?page=wc-orders&action=edit&id=')];
            }
        }
        if (current_user_can('edit_shop_coupons')) {
            $screens['coupons'] = admin_url('edit.php?post_type=shop_coupon');
        }
        return $screens;
    }

    /** The order that is open, by its number, never by its buyer. */
    private static function describeOrder(): string
    {
        $order = wc_get_order(absint($_GET['id'] ?? $_GET['post'] ?? 0));
        if (!$order || !current_user_can('edit_shop_orders')) {
            return 'The screen shows the orders.';
        }
        $open = wp_json_encode(['orderID' => (string) $order->get_id(), 'order' => "#{$order->get_order_number()}"]);
        return "The screen is this order: $open. A request that names no order is about this one: do not ask which. Read it with a tool.";
    }

    /** Tells the Assistant where the person is: the product or the order they have open, never who a buyer is. */
    private static function describe(?\WP_Screen $screen): string
    {
        $person = wp_get_current_user();
        $role = wp_roles()->get_names()[$person->roles[0] ?? ''] ?? '';
        $today = "You talk with {$person->display_name}, $role. Today is " . current_datetime()->format('l Y-m-d') . '.';
        if ($screen && in_array($screen->post_type, ['page', 'post'], true) && $screen->base === 'post' && current_user_can('edit_post', absint($_GET['post'] ?? 0))) {
            $open = wp_json_encode(['id' => absint($_GET['post']), 'title' => get_the_title(absint($_GET['post']))], JSON_UNESCAPED_UNICODE);
            return "$today The screen is this page: $open. A request that names no page is about this one: do not ask which.";
        }
        if (!Site::isShop()) {
            return "$today The screen is: " . get_admin_page_title() . '.';
        }
        if ($screen && $screen->post_type === 'shop_order') {
            return "$today " . self::describeOrder();
        }
        if ($screen && $screen->post_type === 'shop_coupon') {
            return "$today The screen shows the coupons.";
        }
        if (!$screen || $screen->post_type !== 'product') {
            return "$today The screen shows no product.";
        }
        if ($screen->base !== 'post') {
            return "$today The screen shows a list of products.";
        }
        $product = wc_get_product(absint($_GET['post'] ?? 0));
        if (!$product || !current_user_can('edit_product', $product->get_id())) {
            return "$today The screen shows a new product that is not saved yet.";
        }
        $open = wp_json_encode(['productID' => (string) $product->get_id(), 'name' => $product->get_name()], JSON_UNESCAPED_UNICODE);
        return "$today The screen is the page of this product: $open. A request that names no product is about this one: do not ask which. Its fields may hold values that are not saved, so read the product with a tool.";
    }

    private static function button(string $action, string $label, string $class, array $fields = []): void
    {
        echo '<form method="post" action="' . esc_url(admin_url('admin-post.php')) . '"><input type="hidden" name="action" value="' . esc_attr($action) . '">';
        wp_nonce_field($action);
        foreach ($fields as $name => $value) {
            echo '<input type="hidden" name="' . esc_attr($name) . '" value="' . esc_attr($value) . '">';
        }
        echo '<button class="button ' . esc_attr($class) . '">' . esc_html($label) . '</button></form>';
    }

    private static function notice(): void
    {
        $result = get_transient('wispSent' . get_current_user_id());
        $sent = 'Sent.';
        if (is_array($result)) {
            $sent = sprintf('%d e-mails sent.', $result['sent']);
            if ($result['toCall']) {
                $sent .= sprintf(' %d people left a phone number: see Calls to make.', count($result['toCall']));
            }
            if ($result['unsure']) {
                $sent .= ' Sending had stopped at this person, who may not have the message: ' . implode(', ', $result['unsure']) . '.';
            }
            if ($result['failed'] > 0) {
                $sent .= sprintf(' %d e-mails did not leave. These people stay on the list.', $result['failed']);
            }
        }
        $refused = (string) get_transient('wispRefused' . get_current_user_id());
        if ($refused === '') {
            $refused = 'This message was already sent, or it no longer exists.';
        }
        $texts = [
            'connected' => ['success', 'Your two assistants are up to date.'],
            'shown' => ['success', 'Your visitors now see the assistant.'],
            'hidden' => ['success', 'Your visitors do not see the assistant any more. Your team still sees it on your site.'],
            'connectFailed' => ['error', 'The connection did not finish. Start it again from this page: the Console must come back within an hour, to the person who started it.'],
            'cancelled' => ['info', 'Cancelled. Nothing changed on your site.'],
            'left' => ['success', 'Your site is fully disconnected. Both assistants are off, and Wisp no longer accepts this back office.'],
            'leaveFailed' => ['error', 'This answer of Wisp does not match this site. Start the disconnection again from this page.'],
            'sent' => ['success', $sent],
            'sendFailed' => ['error', $refused],
            'actionsSaved' => ['success', 'Saved. Your assistant follows it from its next answer.'],
            'undone' => ['success', 'Undone.'],
            'undoFailed' => ['error', 'Not undone: the product changed since, and that change would be lost.'],
        ];
        $found = $texts[sanitize_key($_GET['wispNotice'] ?? '')] ?? null;
        foreach ($texts as $name => $text) {
            if (strtolower($name) === sanitize_key($_GET['wispNotice'] ?? '')) {
                $found = $text;
            }
        }
        if ($found) {
            echo '<div class="notice notice-' . esc_attr($found[0]) . '"><p>' . esc_html($found[1]) . '</p></div>';
        }
    }

    public static function page(): void
    {
        echo '<div class="wrap wispPage"><h1>Wisp</h1>';
        self::notice();
        if (Connection::current()) {
            self::connected();
        } else {
            self::welcome();
        }
        echo '</div>';
    }

    private static function welcome(): void
    {
        self::leaving();
        $place = self::place();
        $visitors = 'It answers from your public pages, opens the right one, and fills your forms with what people say. It never sees who your clients are.';
        $team = 'It prepares changes: your pages, your comments, and what your other extensions allow, such as an appointment or a contact. Nothing changes before one of you approves it.';
        if (Site::isShop()) {
            $visitors = 'It answers from your public pages and your live stock, and offers to tell people when a product is back. It never sees an order or a customer.';
            $team = 'It says what needs attention and prepares changes: prices, stock, texts, messages. Nothing changes before one of you approves it. It reads your orders without the names of your buyers.';
        }
        echo '<div style="max-width:60em"><h2>Two assistants for your ' . esc_html($place) . '</h2>';
        echo '<p><strong>One on your site, for your visitors.</strong> ' . esc_html($visitors) . '</p>';
        echo '<p><strong>One here, for you and your team.</strong> ' . esc_html($team) . '</p>';
        echo '<h3>How it goes</h3><ol><li>You sign in to Wisp with your e-mail.</li><li>You press one button, and confirm with your fingerprint, your face or the code of your device.</li><li>You come back to your ' . esc_html($place) . ' and try your assistant there. Only your team sees it, until you show it to your visitors.</li></ol><p>You can turn everything off from this page at any time.</p></div>';
        if (!current_user_can(self::OWN)) {
            echo '<p><strong>Ask the owner of the site to connect it.</strong> It takes an administrator of this WordPress.</p>';
            return;
        }
        if (!function_exists('sodium_crypto_sign_keypair')) {
            echo '<div class="notice notice-error inline"><p>This server lacks the PHP sodium extension. Ask your host to turn it on.</p></div>';
            return;
        }
        self::button('wispConnect', 'Connect to Wisp', 'button-primary button-hero');
    }

    /** After a disconnection that nobody finished in the Console. */
    private static function leaving(): void
    {
        $address = Connection::leavingAddress();
        if ($address !== '' && current_user_can(self::OWN)) {
            echo '<div class="notice notice-warning inline"><p><strong>One step is left.</strong> Both assistants are gone from your site. Wisp still keeps them ready for it until you turn them off there.</p><p><a class="button button-primary" href="' . esc_url($address) . '">Turn them off in Wisp</a></p></div>';
        }
    }

    /** What changed, where things are, and one thing to try. */
    private static function firstSteps(): void
    {
        if (!get_option('wispWelcome')) {
            return;
        }
        echo '<div class="notice notice-info inline" style="max-width:60em"><h2>Your ' . esc_html(self::place()) . ' is connected. What changed?</h2><ol>';
        $shown = 'only your team sees an assistant, until you show it to your visitors.';
        if (Connection::isShown()) {
            $shown = 'visitors now see an assistant.';
        }
        echo '<li><strong>On your site</strong>, ' . esc_html($shown) . ' <a href="' . esc_url(home_url('/')) . '" target="_blank" rel="noreferrer">See my site</a>.</li>';
        echo '<li><strong>Here</strong>, your own assistant is the blue button at the bottom right of every page.</li>';
        $try = 'What can you do here?';
        if (Site::isShop()) {
            $try = 'What needs doing today?”. Or open a product and say “Put it on sale until Sunday';
        }
        echo '<li><strong>Try it:</strong> open it and ask “' . esc_html($try) . '”.</li></ol>';
        self::button('wispWelcome', 'Got it', '');
        echo '<p></p></div>';
    }

    /** The extension cannot know that someone paused the Assistant at Wisp, but the script that the site loads says it. */
    private static function pausedInWisp(): void
    {
        $script = WISP_EMBED_PANEL . '/embed/v1/' . (Connection::current()['installationID'] ?? '') . '.js';
        $paused = '<strong>Nobody sees it now.</strong> It is paused at Wisp, or Wisp does not answer. <a href="' . esc_url(Connection::consoleAddress('install')) . '" target="_blank" rel="noreferrer">Look at it in Wisp</a>';
        echo '<script>fetch(' . wp_json_encode($script) . ',{cache:"no-store"}).then((answer)=>answer.text()).then((text)=>{if(text.includes(String.raw`"unavailable\\":true`)){document.getElementById("wispOnSite").innerHTML=' . wp_json_encode($paused, JSON_HEX_TAG) . '}}).catch(()=>{})</script>';
    }

    private static function onSite(): void
    {
        echo '<h2>The assistant on your site</h2>';
        if (Connection::isShown()) {
            echo '<p id="wispOnSite"><strong>Your visitors see it.</strong></p>';
            self::pausedInWisp();
            echo '<div style="display:flex;flex-wrap:wrap;gap:8px">';
            self::button('wispHide', 'Hide it from visitors', '');
        } else {
            echo '<p><strong>Only your team sees it.</strong> <a href="' . esc_url(home_url('/')) . '" target="_blank" rel="noreferrer">Try it on your site</a>, then decide.</p><div style="display:flex;flex-wrap:wrap;gap:8px">';
            self::button('wispShow', 'Show it to my visitors', 'button-primary');
        }
        echo '<a class="button" href="' . esc_url(Connection::consoleAddress('appearance')) . '" target="_blank" rel="noreferrer">Change its colours and its words</a></div>';
        echo '<p class="description">To stop it on every page at once, even on those that a visitor has open, <a href="' . esc_url(Connection::consoleAddress('install')) . '" target="_blank" rel="noreferrer">pause it in Wisp</a>. <a href="' . esc_url(WISP_EMBED_CONSOLE . '/install') . '" target="_blank" rel="noreferrer">See your conversations of the month in Wisp</a>.</p>';
    }

    private static function outdated(): void
    {
        if (!Connection::isOutdated() || !current_user_can(self::OWN)) {
            return;
        }
        echo '<div class="notice notice-info inline" style="max-width:60em"><p><strong>Your assistants can do more now.</strong> This version of the extension brings new tools. Wisp opens, updates the assistants you have, and brings you back. Your colours and conversations stay.</p>';
        self::button('wispConnect', 'Update my assistants', 'button-primary');
        echo '<p></p></div>';
    }

    /** What the shop has to send, to call and to tell. */
    private static function messages(): void
    {
        echo '<h2>Messages to send</h2>';
        $drafts = Visitors::drafts();
        if (!$drafts) {
            echo '<p>No draft. When a product is back, ask the assistant to write to the people waiting.</p>';
        }
        foreach ($drafts as $draft) {
            $product = wc_get_product((int) $draft['productID']);
            $name = 'Deleted product';
            if ($product) {
                $name = $product->get_name();
            }
            echo '<div class="card"><h3>' . esc_html("$name, " . Shop::people((int) $draft['recipients'])) . '</h3><p>' . nl2br(esc_html($draft['body'])) . '</p>';
            self::button('wispSend', 'Send', 'button-primary', ['messageID' => $draft['messageID']]);
            echo '</div>';
        }
        $calls = Visitors::calls();
        if ($calls && current_user_can('edit_shop_orders')) {
            echo '<h2>Calls to make</h2><table class="widefat striped" style="max-width:60em"><thead><tr><th>Number</th><th>Say</th><th></th></tr></thead><tbody>';
            foreach ($calls as $call) {
                echo '<tr><td>' . esc_html($call['contact']) . '</td><td>' . esc_html($call['body']) . '</td><td>';
                self::button('wispCalled', 'Called', '', ['requestID' => $call['requestID']]);
                echo '</td></tr>';
            }
            echo '</tbody></table>';
        }
        echo '<h2>People waiting for a product</h2>';
        $waiting = Shop::waiting();
        if (!$waiting) {
            echo '<p>Nobody is waiting.</p>';
        } else {
            echo '<table class="widefat striped" style="max-width:60em"><thead><tr><th>Product</th><th>People</th></tr></thead><tbody>';
            foreach ($waiting as $productID => $people) {
                echo '<tr><td><a href="' . esc_url((string) get_edit_post_link($productID)) . '">' . esc_html(get_the_title($productID)) . '</a></td><td>' . esc_html((string) $people) . '</td></tr>';
            }
            echo '</tbody></table>';
        }
    }

    /** The owner decides here what the assistant of the team may read and prepare. */
    private static function actions(): void
    {
        echo '<h2>What your assistant can do here</h2>';
        $groups = Actions::choices();
        if (!$groups) {
            echo '<p>From WordPress 6.9, your other extensions can tell your assistant what they let it do. Update WordPress to see it here.</p>';
            return;
        }
        echo '<p style="max-width:60em">Your extensions declare these actions. Your assistant reads with the first ones, and prepares a card for the others: a person approves each change. What deletes, or touches payments, access or settings, starts turned off.</p>';
        echo '<form method="post" action="' . esc_url(admin_url('admin-post.php')) . '" style="max-width:60em"><input type="hidden" name="action" value="wispActions">';
        wp_nonce_field('wispActions');
        foreach ($groups as $source => $actions) {
            $on = count(array_filter($actions, fn (array $action) => $action['isOn']));
            echo '<details style="border-top:1px solid #c3c4c7;padding:10px 0"><summary style="cursor:pointer"><strong>' . esc_html($source) . '</strong> <span class="description">' . esc_html("$on of " . count($actions) . ' on') . '</span></summary>';
            usort($actions, fn (array $left, array $right) => $right['isRead'] <=> $left['isRead']);
            foreach ($actions as $action) {
                self::action($action);
            }
            echo '</details>';
        }
        echo '<p><button class="button button-primary">Save</button></p></form>';
    }

    private static function action(array $action): void
    {
        $level = 'Prepares a card';
        if ($action['isRead']) {
            $level = 'Reads';
        }
        if ($action['isRisky']) {
            $level .= ', sensitive';
        }
        echo '<label style="display:grid;grid-template-columns:24px 1fr;padding:6px 0"><input type="checkbox" name="on[]" value="' . esc_attr($action['name']) . '"' . checked($action['isOn'], true, false) . '><span><strong>' . esc_html($action['label']) . '</strong> <span class="description">' . esc_html($level) . '</span><br>' . esc_html(wp_trim_words($action['about'], 28)) . '</span></label>';
    }

    private static function connected(): void
    {
        self::firstSteps();
        self::outdated();
        if (current_user_can(self::OWN)) {
            self::onSite();
        }
        if (Site::isShop()) {
            self::messages();
        }
        if (current_user_can(self::OWN)) {
            self::actions();
        }
        echo '<h2>Changes made with Wisp</h2><p>What people approved on a card, here or in a connected back office. Changes made by hand in WooCommerce are not listed.</p>';
        $entries = Proposals::entries();
        if (!$entries) {
            echo '<p>Every change you approve is written here, with the name of the person. It can be undone.</p>';
        } else {
            echo '<table class="widefat striped" style="max-width:60em"><thead><tr><th>Change</th><th>By</th><th>When</th><th></th></tr></thead><tbody>';
            foreach ($entries as $entry) {
                $title = $entry['title'];
                if ($entry['undone']) {
                    $title = "Taken back: $title";
                }
                echo '<tr><td>' . esc_html($title) . '</td><td>' . esc_html($entry['staffName']) . '</td><td>' . esc_html(wp_date('j M Y, H:i', (int) strtotime($entry['at']))) . '</td><td>';
                if ($entry['undoable'] && !$entry['undone']) {
                    self::button('wispUndo', 'Undo', '', ['entryID' => $entry['entryID']]);
                }
                echo '</td></tr>';
            }
            echo '</tbody></table>';
        }
        if (current_user_can(self::OWN)) {
            echo '<h2>Connection</h2><p id="wispCheck">Checking…</p>';
            echo '<details style="max-width:60em"><summary class="button">Disconnect…</summary><p><strong>What stops:</strong> both assistants disappear, also on pages that are open. Wisp opens and asks you to confirm. Nothing stops before that.</p><p><strong>What stays:</strong> everything of your ' . esc_html(self::place()) . ', and the list of changes made here.</p>';
            self::button('wispDisconnect', 'Disconnect my ' . self::place(), 'button-link-delete');
            echo '<p>Does Wisp not open, or have you lost your account there? Turn both assistants off on this site only. You can finish at Wisp later.</p>';
            self::button('wispTurnOff', 'Turn off here only', '');
            echo '</details>';
        }
    }
}
