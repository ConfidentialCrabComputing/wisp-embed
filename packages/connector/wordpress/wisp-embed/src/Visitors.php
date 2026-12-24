<?php

namespace Wisp\Embed;

use WC_Product;

/** What a visitor may ask for without signing in: a card first, then one stored request. */
final class Visitors
{
    private const PER_MINUTE = ['read' => 300, 'send' => 30];
    private const CLAIM_SECONDS = 600;
    private const CONTACT = '/^(?:[^\s@]+@[^\s@]+\.[^\s@]+|\+?[\d .()-]{8,20})$/';

    /** Counts one request of this visitor in one step of the database, so that a burst cannot pass between a read and a write. */
    public static function limit(string $kind): void
    {
        global $wpdb;
        $table = Store::table('wispRates');
        $minute = intdiv(time(), 60);
        $address = sanitize_text_field(wp_unslash($_SERVER['REMOTE_ADDR'] ?? ''));
        $key = substr(hash_hmac('sha256', "$kind|$minute|$address", wp_salt()), 0, 40);
        Store::must($wpdb->query($wpdb->prepare("INSERT INTO $table (rateKey, count, minute) VALUES (%s, 1, %d) ON DUPLICATE KEY UPDATE count = count + 1", $key, $minute)));
        if (random_int(1, 50) === 1) {
            $wpdb->query($wpdb->prepare("DELETE FROM $table WHERE minute < %d", $minute - 1));
        }
        if ((int) $wpdb->get_var($wpdb->prepare("SELECT count FROM $table WHERE rateKey = %s", $key)) > self::PER_MINUTE[$kind]) {
            throw new Refusal('tooManyRequests');
        }
    }

    /** The texts of the cards, in the language of the panel. */
    private static function words(string $locale): array
    {
        if ($locale === 'fr') {
            return ['title' => 'Me prévenir du retour de %s', 'product' => 'Produit', 'choice' => 'Version', 'to' => 'Envoyé à', 'only' => '%s, pour ce seul sujet', 'confirm' => 'Prévenez-moi', 'contact' => 'Votre e-mail ou votre téléphone', 'done' => 'C’est noté : la boutique écrit à la personne dès le retour de %s.', 'hello' => 'Bonjour,', 'back' => '%s est de retour', 'news' => 'Des nouvelles de %s', 'why' => 'Vous avez demandé cette nouvelle sur notre site. Nous n’utilisons votre adresse pour rien d’autre.'];
        }
        return ['title' => 'Tell me when %s is back', 'product' => 'Product', 'choice' => 'Version', 'to' => 'Sent to', 'only' => '%s, for this one subject', 'confirm' => 'Tell me', 'contact' => 'Your e-mail or phone number', 'done' => 'Noted: the shop writes to the person as soon as %s is back.', 'hello' => 'Hello,', 'back' => '%s is back in stock', 'news' => 'News about %s', 'why' => 'You asked for this news on our site. We use your address for nothing else.'];
    }

    /** The version the person needs, when the shop says that a product exists in several. */
    private static function choice(WC_Product $product, array $arguments): string
    {
        $choices = (array) apply_filters('wisp_embed_choices', [], $product);
        $choice = sanitize_text_field((string) ($arguments['choice'] ?? ''));
        if (count($choices) > 1 && !in_array($choice, $choices, true)) {
            throw new Refusal('Ask which version they need, then send it as choice: ' . implode(', ', $choices) . '. It exists in no other.');
        }
        return $choice;
    }

    public static function card(string $tool, array $arguments, string $locale = 'en'): array
    {
        if ($tool !== 'requestRestock') {
            throw new Refusal("No tool named $tool");
        }
        $product = Shop::publicProduct($arguments['productID'] ?? 0);
        $name = $product->get_name();
        if ($product->is_in_stock()) {
            throw new Refusal("$name is in stock: the person can order it now, on {$product->get_permalink()}");
        }
        $words = self::words($locale);
        $rows = [['label' => $words['product'], 'value' => $name], ['label' => $words['choice'], 'value' => self::choice($product, $arguments)], ['label' => $words['to'], 'value' => sprintf($words['only'], wp_specialchars_decode(get_bloginfo('name'), ENT_QUOTES))]];
        return [
            'title' => sprintf($words['title'], $name),
            'rows' => array_values(array_filter($rows, fn (array $row) => $row['value'] !== '')),
            'confirm' => $words['confirm'],
            'contact' => ['label' => $words['contact'], 'required' => true],
        ];
    }

    public static function request(array $body): string
    {
        global $wpdb;
        $requestID = strtolower((string) ($body['requestID'] ?? ''));
        $arguments = (array) ($body['arguments'] ?? []);
        $contact = trim(sanitize_text_field((string) ($body['contact'] ?? '')));
        if (!wp_is_uuid($requestID) || strlen($contact) > 200) {
            throw new Refusal('badRequest');
        }
        $product = Shop::publicProduct($arguments['productID'] ?? 0);
        $locale = (string) ($body['locale'] ?? 'en');
        $done = sprintf(self::words($locale)['done'], $product->get_name());
        $digest = hash('sha256', wp_json_encode([$body['tool'] ?? '', $product->get_id(), $contact]));
        $known = Store::row('wispRequests', 'requestID', $requestID);
        if ($known) {
            if (!hash_equals($known['digest'], $digest)) {
                throw new Refusal('requestReused');
            }
            return $done;
        }
        self::card((string) ($body['tool'] ?? ''), $arguments, $locale);
        if (!preg_match(self::CONTACT, $contact)) {
            throw new Refusal('contactNeeded');
        }
        $table = Store::table('wispRequests');
        $openKey = hash('sha256', $product->get_id() . '|' . strtolower($contact));
        Store::must($wpdb->query($wpdb->prepare("INSERT INTO $table (requestID, productID, contact, digest, openKey, state, createdAt, choice, locale) VALUES (%s, %d, %s, %s, %s, 'open', %s, %s, %s) ON DUPLICATE KEY UPDATE choice = VALUES(choice), locale = VALUES(locale)", $requestID, $product->get_id(), $contact, $digest, $openKey, Store::now(), self::choice($product, $arguments), substr($locale, 0, 2))));
        return $done;
    }

    /** The day the next delivery is expected, when another system of the shop knows it. */
    private static function expected(WC_Product $product): string
    {
        return (string) apply_filters('wisp_embed_expected', '', $product);
    }

    /** What the card of a message shows: who gets it, and what it may say today. */
    public static function prepare(WC_Product $product, string $written): array
    {
        global $wpdb;
        $name = $product->get_name();
        $people = $wpdb->get_results($wpdb->prepare('SELECT contact, choice FROM ' . Store::table('wispRequests') . " WHERE productID = %d AND state = 'open'", $product->get_id()), ARRAY_A);
        $contacts = array_map(fn (array $person) => self::withChoice($person['contact'], $person['choice']), $people);
        if (!$contacts) {
            throw new Refusal("Nobody is waiting for $name.");
        }
        $outcomes = [['key' => 'send', 'label' => 'Approve and send'], ['key' => 'draft', 'label' => 'Keep as a draft']];
        [$note, $usual] = ['A greeting, the address of the product and the name of your shop are added. Each person gets one message, and leaves the list.', "Hello, $name is back in stock."];
        if (self::kind($product) === 'date') {
            $day = self::expected($product);
            [$note, $usual] = ['It is still out of stock, so this message can only say when it comes back. People stay on the list, and you can write again on the day. Someone who only left a number is called on that day.', "Hello, $name comes back around $day. We write to you again on the day."];
            if ($day === '') {
                $note = 'It is out of stock, so this message cannot leave yet. Keep the draft, and send it once the product is back.';
                $outcomes = [$outcomes[1]];
            }
        }
        $body = sanitize_textarea_field($written);
        if ($body === '') {
            $body = $usual;
        }
        $about = array_filter([['label' => 'To', 'value' => implode(', ', $contacts)], ['label' => 'They use the site in', 'value' => implode(' and ', self::languages($product->get_id()))]], fn (array $line) => $line['value'] !== '');
        return ['title' => 'Message to ' . Shop::people(count($contacts)) . " waiting for $name", 'note' => $note, 'about' => array_values($about), 'outcomes' => $outcomes, 'fields' => [['name' => 'body', 'label' => 'Message', 'kind' => 'longText', 'before' => null, 'value' => $body, 'editable' => true]]];
    }

    /** @return string[] The languages of the people who wait for a product, as they used the site. */
    public static function languages(int $productID): array
    {
        global $wpdb;
        $locales = $wpdb->get_col($wpdb->prepare('SELECT DISTINCT locale FROM ' . Store::table('wispRequests') . " WHERE productID = %d AND state = 'open' AND locale <> ''", $productID));
        return array_map(fn (string $locale) => ['fr' => 'French'][$locale] ?? 'English', $locales);
    }

    /** A text with the version that the person asked for, when there is one. */
    private static function withChoice(string $text, string $choice): string
    {
        if ($choice === '') {
            return $text;
        }
        return "$text ($choice)";
    }

    private static function kind(WC_Product $product): string
    {
        if ($product->is_in_stock() && Shop::onSite($product)) {
            return 'back';
        }
        return 'date';
    }

    /** @return array{string, string} The ID and the kind of the new draft. */
    public static function keep(WC_Product $product, string $body): array
    {
        global $wpdb;
        [$messageID, $kind] = [wp_generate_uuid4(), self::kind($product)];
        Store::must($wpdb->insert(Store::table('wispMessages'), ['messageID' => $messageID, 'productID' => $product->get_id(), 'body' => $body, 'recipients' => Shop::waiting()[$product->get_id()] ?? 0, 'price' => $product->get_price('edit'), 'kind' => $kind, 'state' => 'draft', 'createdAt' => Store::now()]));
        return [$messageID, $kind];
    }

    /** Takes a message to send: a draft, or one whose sending stopped long ago. */
    private static function claim(string $messageID): void
    {
        global $wpdb;
        $table = Store::table('wispMessages');
        $stopped = gmdate('Y-m-d H:i:s', time() - self::CLAIM_SECONDS);
        if (!Store::must($wpdb->query($wpdb->prepare("UPDATE $table SET state = 'sending', claimedAt = %s WHERE messageID = %s AND (state = 'draft' OR (state = 'sending' AND claimedAt < %s))", Store::now(), $messageID, $stopped)))) {
            throw new Refusal('This message was already sent.');
        }
    }

    /*
     * Sends one draft to each person who waits, one message each, and closes
     * their requests. Each person is taken before their e-mail leaves, so two
     * people pressing Send write once. After a stop in the middle, sending
     * goes on with everyone left. Nobody can tell whether the e-mail it
     * stopped at had left, so that person is named instead of written again.
     * Gives how many e-mails left and which phone numbers remain to call.
     */
    public static function send(string $messageID, bool $isLogged = true): array
    {
        global $wpdb;
        $requests = Store::table('wispRequests');
        $message = Store::row('wispMessages', 'messageID', $messageID) ?? throw new Refusal('messageNotFound');
        $product = Shop::product((int) $message['productID']);
        $isBack = $message['kind'] === 'back';
        if ($isBack && self::kind($product) !== 'back') {
            throw new Refusal("{$product->get_name()} cannot be ordered now, so nobody was written to.");
        }
        if ($message['price'] !== null && round((float) $message['price'] - (float) $product->get_price('edit'), 2) !== 0.0) {
            throw new Refusal("The price of {$product->get_name()} changed since this message was written. Prepare a new message.");
        }
        if (!$isBack && self::expected($product) === '') {
            throw new Refusal("Nobody knows when {$product->get_name()} comes back, so nobody was written to.");
        }
        self::claim($messageID);
        $name = $product->get_name();
        $shop = wp_specialchars_decode(get_bloginfo('name'), ENT_QUOTES);
        $after = ['state' => 'done', 'openKey' => null];
        if (!$isBack) {
            $after = ['state' => 'open'];
        }
        $written = $message['body'];
        if (!str_contains($written, $product->get_permalink())) {
            $written .= "\n\n" . $product->get_permalink();
        }
        $people = $wpdb->get_results($wpdb->prepare("SELECT requestID, contact, choice, locale FROM $requests WHERE productID = %d AND state = 'open'", $message['productID']), ARRAY_A);
        $result = ['sent' => 0, 'toCall' => [], 'failed' => 0, 'unsure' => []];
        if ($message['state'] === 'sending') {
            $stopped = ['productID' => $message['productID'], 'state' => 'sending'];
            $result['unsure'] = $wpdb->get_col($wpdb->prepare("SELECT contact FROM $requests WHERE productID = %d AND state = 'sending'", $message['productID']));
            Store::must($wpdb->update($requests, ['state' => 'done', 'openKey' => null], $stopped));
        }
        foreach ($people as $person) {
            $who = ['requestID' => $person['requestID']];
            if (!Store::must($wpdb->update($requests, ['state' => 'sending'], [...$who, 'state' => 'open']))) {
                continue;
            }
            if (!is_email($person['contact']) && !$isBack) {
                Store::must($wpdb->update($requests, $after, $who));
                continue;
            }
            if (!is_email($person['contact'])) {
                $result['toCall'][] = $person['contact'];
                Store::must($wpdb->update($requests, ['state' => 'toCall', 'openKey' => null], $who));
                continue;
            }
            if (self::mail($person, $name, $shop, $written, $isBack)) {
                $result['sent'] += 1;
            } else {
                $result['failed'] += 1;
                Store::must($wpdb->update($requests, ['state' => 'open'], $who));
                continue;
            }
            Store::must($wpdb->update($requests, $after, $who));
        }
        Store::must($wpdb->update(Store::table('wispMessages'), ['state' => 'sent'], ['messageID' => $messageID]));
        if ($isLogged) {
            Proposals::log('sendMessage', "Message about $name sent to " . Shop::people($result['sent']), [], null);
        }
        return $result;
    }

    /** One message in the language of the person who asked, around the words that the shop approved. */
    private static function mail(array $person, string $name, string $shop, string $written, bool $isBack): bool
    {
        $locale = $person['locale'];
        if ($locale === '') {
            $locale = substr(get_locale(), 0, 2);
        }
        $words = self::words($locale);
        $title = $words['news'];
        if ($isBack) {
            $title = $words['back'];
        }
        $hello = $words['hello'] . "\n\n";
        if (preg_match('/^(hello|hi|dear|good|bonjour|bonsoir)\b/i', $written)) {
            $hello = '';
        }
        return wp_mail($person['contact'], sprintf($title, self::withChoice($name, $person['choice'])), "$hello$written\n\n$shop\n\n{$words['why']}");
    }

    /** The people who only left a number, until someone called them. */
    public static function calls(): array
    {
        global $wpdb;
        [$requests, $messages] = [Store::table('wispRequests'), Store::table('wispMessages')];
        return $wpdb->get_results("SELECT requestID, productID, contact, DATE(createdAt) AS at, COALESCE((SELECT body FROM $messages m WHERE m.productID = r.productID AND m.state = 'sent' ORDER BY m.claimedAt DESC LIMIT 1), '') AS body FROM $requests r WHERE state = 'toCall' ORDER BY createdAt", ARRAY_A);
    }

    public static function called(string $requestID): void
    {
        global $wpdb;
        $wpdb->update(Store::table('wispRequests'), ['state' => 'done'], ['requestID' => $requestID, 'state' => 'toCall']);
    }

    public static function drafts(): array
    {
        global $wpdb;
        $stopped = gmdate('Y-m-d H:i:s', time() - self::CLAIM_SECONDS);
        $waiting = Shop::waiting();
        $drafts = $wpdb->get_results($wpdb->prepare('SELECT * FROM ' . Store::table('wispMessages') . " WHERE state = 'draft' OR (state = 'sending' AND claimedAt < %s) ORDER BY createdAt DESC LIMIT 20", $stopped), ARRAY_A);
        $drafts = array_map(fn (array $draft) => [...$draft, 'recipients' => $waiting[(int) $draft['productID']] ?? 0], $drafts);
        return array_values(array_filter($drafts, fn (array $draft) => $draft['recipients'] > 0 || $draft['state'] === 'sending'));
    }
}
