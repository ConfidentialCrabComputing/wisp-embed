<?php

namespace Wisp\Embed;

/*
 * The link with Wisp. The extension makes a signing key on this server and
 * sends only its public half to the Console. A Member approves it there,
 * and the Console comes back with three identifiers and the state that this
 * server drew. The private half never leaves the server, and nothing that
 * travels through the browser is secret.
 */
final class Connection
{
    private const OPTION = 'wispConnection';
    private const PENDING = 'wispPending';
    private const PENDING_SECONDS = 3600;
    private const PASS_SECONDS = 60;
    private const PASS_PURPOSE = 'wisp-embed/staff-pass/v1';
    private const IDENTIFIERS = ['installationID', 'staffAssistantID', 'keyID'];

    public static function current(): ?array
    {
        $stored = get_option(self::OPTION);
        if (!is_array($stored)) {
            return null;
        }
        return $stored;
    }

    /** Whether visitors see the Assistant, or only the people who manage the shop. A connection of an older version showed it to everybody. */
    public static function isShown(): bool
    {
        return self::current()['visitors'] ?? true;
    }

    public static function show(bool $shown): void
    {
        $connection = self::current();
        if ($connection) {
            update_option(self::OPTION, [...$connection, 'visitors' => $shown], false);
            self::forgetPages();
        }
    }

    /** Pages that a cache kept would go on with the former choice, so the common caches are emptied. */
    private static function forgetPages(): void
    {
        wp_cache_flush();
        do_action('litespeed_purge_all');
        foreach (['rocket_clean_domain', 'w3tc_flush_all', 'wp_cache_clear_cache', 'sg_cachepress_purge_cache'] as $empty) {
            if (function_exists($empty)) {
                $empty();
            }
        }
    }

    /** A screen of the Console about the Assistant of the site: appearance or install. */
    public static function consoleAddress(string $screen): string
    {
        $assistantID = self::current()['publicAssistantID'] ?? '';
        if ($assistantID === '') {
            return WISP_EMBED_CONSOLE;
        }
        return WISP_EMBED_CONSOLE . "/assistants/$assistantID/$screen";
    }

    /** Whether the Assistants were prepared by an older version, without the tools that this one brings. */
    public static function isOutdated(): bool
    {
        $connection = self::current();
        return $connection !== null && version_compare($connection['version'] ?? '0', TOOLS_VERSION, '<');
    }

    public static function siteOrigin(): string
    {
        $parts = wp_parse_url(home_url());
        $port = '';
        if (isset($parts['port'])) {
            $port = ':' . $parts['port'];
        }
        return $parts['scheme'] . '://' . $parts['host'] . $port;
    }

    public static function base64URL(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    /** Draws a new key and state for this person, and gives the address of the Console to open. */
    public static function begin(int $userID): string
    {
        $pair = sodium_crypto_sign_keypair();
        $state = self::base64URL(random_bytes(32));
        update_option(self::PENDING, ['state' => $state, 'userID' => $userID, 'expiresAt' => time() + self::PENDING_SECONDS, 'secret' => self::seal(sodium_crypto_sign_secretkey($pair))], false);
        $language = 'en';
        if (str_starts_with(get_locale(), 'fr')) {
            $language = 'fr';
        }
        $request = [
            'v' => 1,
            'siteOrigin' => self::siteOrigin(),
            'siteName' => self::siteName(),
            'pack' => 'woocommerce',
            'publicKey' => self::base64URL(sodium_crypto_sign_publickey($pair)),
            'state' => $state,
            'returnURL' => admin_url('admin.php?page=wisp-embed'),
            'contentURL' => rest_url('wisp/v1/content'),
            'helpURL' => 'mailto:' . get_option('woocommerce_email_from_address', get_option('admin_email')),
            'locale' => $language,
            'shown' => self::current() !== null && self::isShown(),
        ];
        $accent = self::accent();
        if ($accent !== null) {
            $request['accent'] = $accent;
        }
        return WISP_EMBED_CONSOLE . '/connect?request=' . self::base64URL(wp_json_encode($request));
    }

    /** Ends what begin started, once, for the same person and before it expires. */
    public static function finish(int $userID, array $answer): bool
    {
        $pending = get_option(self::PENDING);
        $state = (string) ($answer['state'] ?? '');
        if (!is_array($pending) || $pending['userID'] !== $userID || $pending['expiresAt'] < time() || !hash_equals($pending['state'], $state)) {
            return false;
        }
        $connection = ['secret' => $pending['secret'], 'connectedAt' => Store::now(), 'version' => VERSION, 'visitors' => self::current() !== null && self::isShown()];
        foreach (self::IDENTIFIERS as $name) {
            $value = strtolower((string) ($answer[$name] ?? ''));
            if (!wp_is_uuid($value)) {
                return false;
            }
            $connection[$name] = $value;
        }
        if (wp_is_uuid(strtolower((string) ($answer['publicAssistantID'] ?? '')))) {
            $connection['publicAssistantID'] = strtolower($answer['publicAssistantID']);
        }
        delete_option(self::PENDING);
        delete_option('wispLeaving');
        update_option('wispWelcome', '1', false);
        update_option(self::OPTION, $connection, false);
        return true;
    }

    public static function forget(): void
    {
        delete_option(self::OPTION);
        delete_option(self::PENDING);
    }

    /*
     * Prepares the way to the Console, where a Member confirms. The connection
     * stays until the Console sends the person back with the same state, so
     * that cancelling there changes nothing here.
     */
    public static function leave(): void
    {
        $connection = self::current();
        if ($connection) {
            $leaving = array_intersect_key($connection, array_flip(self::IDENTIFIERS));
            update_option('wispLeaving', [...$leaving, 'state' => self::base64URL(random_bytes(32))], false);
        }
    }

    public static function leavingAddress(): string
    {
        $leaving = get_option('wispLeaving');
        if (!is_array($leaving)) {
            return '';
        }
        $request = ['v' => 1, 'siteOrigin' => self::siteOrigin(), 'siteName' => self::siteName(), 'returnURL' => admin_url('admin.php?page=wisp-embed'), ...$leaving];
        return WISP_EMBED_CONSOLE . '/disconnect?request=' . self::base64URL(wp_json_encode($request));
    }

    public static function left(string $state): bool
    {
        $leaving = get_option('wispLeaving');
        if (!is_array($leaving) || !hash_equals($leaving['state'], $state)) {
            return false;
        }
        delete_option('wispLeaving');
        self::forget();
        return true;
    }

    private static function siteName(): string
    {
        $name = mb_substr(trim(wp_specialchars_decode(get_bloginfo('name'), ENT_QUOTES)), 0, 60);
        if ($name === '') {
            return 'Shop';
        }
        return $name;
    }

    /** The accent colour of the theme, when it has one written as #rrggbb. */
    private static function accent(): ?string
    {
        $palette = wp_get_global_settings(['color', 'palette', 'theme']);
        foreach (['accent', 'primary', 'accent-1', 'contrast'] as $slug) {
            foreach ((array) $palette as $colour) {
                if (($colour['slug'] ?? '') === $slug && preg_match('/^#[0-9a-f]{6}$/i', $colour['color'] ?? '')) {
                    return strtolower($colour['color']);
                }
            }
        }
        return null;
    }

    /** Signs a pass that names one signed-in person for the staff Assistant. The browser trades it once, within a minute. */
    public static function staffPass(int $userID): string
    {
        $connection = self::current();
        $secret = $connection && self::open($connection['secret']);
        if (!$secret) {
            throw new Refusal('notConnected');
        }
        $now = time();
        $person = 'staff-' . substr(hash_hmac('sha256', (string) $userID, self::sealingKey()), 0, 32);
        return self::signPass(['v' => 1, 'passID' => self::base64URL(random_bytes(32)), 'keyID' => $connection['keyID'], 'assistantID' => $connection['staffAssistantID'], 'endUserID' => $person, 'issuedAt' => $now, 'expiresAt' => $now + self::PASS_SECONDS], self::open($connection['secret']));
    }

    public static function signPass(array $pass, string $secret): string
    {
        $payload = self::base64URL(json_encode($pass, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));
        return "wsp_$payload." . self::base64URL(sodium_crypto_sign_detached(self::PASS_PURPOSE . ".$payload", $secret));
    }

    private static function sealingKey(): string
    {
        return hash('sha256', 'wisp-embed' . wp_salt('auth') . wp_salt('secure_auth'), true);
    }

    private static function seal(string $secret): string
    {
        $nonce = random_bytes(SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        return base64_encode($nonce . sodium_crypto_secretbox($secret, $nonce, self::sealingKey()));
    }

    private static function open(string $sealed): string
    {
        $bytes = base64_decode($sealed);
        $nonce = substr($bytes, 0, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES);
        return (string) sodium_crypto_secretbox_open(substr($bytes, SODIUM_CRYPTO_SECRETBOX_NONCEBYTES), $nonce, self::sealingKey());
    }
}
