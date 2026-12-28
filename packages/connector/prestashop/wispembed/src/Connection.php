<?php

namespace Wisp\Embed;

use Configuration;
use Context;
use Language;
use Tools;

/*
 * The link with Wisp. The Console sends the person back to the shop and not
 * to the back office, whose address is a secret of a PrestaShop. A cookie
 * that the back office gave to this browser proves there that it is the one
 * that started, and shows the Assistant before visitors see it.
 */
final class Connection
{
    private const PENDING_SECONDS = 3600;
    private const TEAM_COOKIE = 'wispTeam';
    private const TEAM_SECONDS = 86400;

    public static function current(): ?array
    {
        return Store::setting('WISP_CONNECTION');
    }

    public static function isShown(): bool
    {
        return (bool) (self::current()['visitors'] ?? false);
    }

    public static function show(bool $shown): void
    {
        $connection = self::current();
        if ($connection) {
            Store::keep('WISP_CONNECTION', [...$connection, 'visitors' => $shown]);
            Tools::clearSmartyCache();
        }
    }

    public static function isOutdated(): bool
    {
        $connection = self::current();
        return $connection !== null && version_compare($connection['version'] ?? '0', TOOLS_VERSION, '<');
    }

    private static function sealingKey(): string
    {
        return hash('sha256', 'wisp-embed' . _COOKIE_KEY_ . _NEW_COOKIE_KEY_, true);
    }

    public static function siteOrigin(): string
    {
        return rtrim(Tools::getShopDomainSsl(true), '/');
    }

    /** The address of a page of this module on the shop. */
    public static function shopAddress(string $page, array $parameters = []): string
    {
        return Context::getContext()->link->getModuleLink('wispembed', $page, $parameters);
    }

    /** Gives this browser the proof that it belongs to the team, for the pages of the shop. */
    public static function recognize(int $employeeID): void
    {
        $expiresAt = time() + self::TEAM_SECONDS;
        $value = "$employeeID.$expiresAt";
        setcookie(self::TEAM_COOKIE, "$value." . hash_hmac('sha256', $value, self::sealingKey()), ['expires' => $expiresAt, 'path' => '/', 'httponly' => true, 'samesite' => 'Lax', 'secure' => str_starts_with(self::siteOrigin(), 'https:')]);
    }

    /** The employee whose browser this is, or 0 for a visitor. */
    public static function teamMember(): int
    {
        [$employeeID, $expiresAt, $proof] = [...explode('.', (string) ($_COOKIE[self::TEAM_COOKIE] ?? '')), '', '', ''];
        if ((int) $expiresAt < time() || !hash_equals(hash_hmac('sha256', "$employeeID.$expiresAt", self::sealingKey()), (string) $proof)) {
            return 0;
        }
        if (!Rights::isStill((int) $employeeID, 'READ')) {
            return 0;
        }
        return (int) $employeeID;
    }

    public static function begin(int $employeeID): string
    {
        $key = Signing::newKey(self::sealingKey());
        $state = Signing::state();
        Store::keep('WISP_PENDING', ['state' => $state, 'employeeID' => $employeeID, 'expiresAt' => time() + self::PENDING_SECONDS, 'secret' => $key['secret']]);
        $locale = 'en';
        if (Language::getIsoById((int) Configuration::get('PS_LANG_DEFAULT')) === 'fr') {
            $locale = 'fr';
        }
        return Signing::address(WISP_EMBED_CONSOLE, 'connect', [
            'v' => 1,
            'siteOrigin' => self::siteOrigin(),
            'siteName' => self::siteName(),
            'pack' => 'prestashop',
            'publicKey' => $key['publicKey'],
            'state' => $state,
            'returnURL' => self::shopAddress('link'),
            'contentURL' => self::shopAddress('api', ['route' => '/content']),
            'helpURL' => 'mailto:' . Configuration::get('PS_SHOP_EMAIL'),
            'locale' => $locale,
            'shown' => self::current() !== null && self::isShown(),
        ]);
    }

    private static function siteName(): string
    {
        $name = mb_substr(trim((string) Configuration::get('PS_SHOP_NAME')), 0, 60);
        if ($name === '') {
            return 'Shop';
        }
        return $name;
    }

    /** Ends what begin started, once, in the browser that started it and before it expires. */
    public static function finish(array $answer): bool
    {
        $pending = Store::setting('WISP_PENDING');
        if (!$pending || $pending['employeeID'] !== self::teamMember() || $pending['expiresAt'] < time() || !hash_equals($pending['state'], (string) ($answer['state'] ?? ''))) {
            return false;
        }
        $connection = ['secret' => $pending['secret'], 'connectedAt' => Store::now(), 'version' => VERSION, 'visitors' => self::current() !== null && self::isShown()];
        foreach ([...Signing::IDENTIFIERS, 'publicAssistantID'] as $name) {
            $value = strtolower((string) ($answer[$name] ?? ''));
            if (!preg_match('/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/', $value)) {
                return false;
            }
            $connection[$name] = $value;
        }
        Store::keep('WISP_PENDING', null);
        Store::keep('WISP_LEAVING', null);
        Store::keep('WISP_CONNECTION', $connection);
        Tools::clearSmartyCache();
        return true;
    }

    public static function forget(): void
    {
        Store::keep('WISP_CONNECTION', null);
        Store::keep('WISP_PENDING', null);
        Tools::clearSmartyCache();
    }

    /** Prepares the way to the Console, where a Member confirms. The connection stays until then. */
    public static function leave(int $employeeID): void
    {
        $connection = self::current();
        if ($connection) {
            Store::keep('WISP_LEAVING', [...array_intersect_key($connection, array_flip(Signing::IDENTIFIERS)), 'state' => Signing::state(), 'employeeID' => $employeeID]);
        }
    }

    public static function leavingAddress(): string
    {
        $leaving = Store::setting('WISP_LEAVING');
        if (!$leaving) {
            return '';
        }
        unset($leaving['employeeID']);
        return Signing::address(WISP_EMBED_CONSOLE, 'disconnect', ['v' => 1, 'siteOrigin' => self::siteOrigin(), 'siteName' => self::siteName(), 'returnURL' => self::shopAddress('link'), ...$leaving]);
    }

    public static function left(string $state): bool
    {
        $leaving = Store::setting('WISP_LEAVING');
        if (!$leaving || $leaving['employeeID'] !== self::teamMember() || !hash_equals($leaving['state'], $state)) {
            return false;
        }
        Store::keep('WISP_LEAVING', null);
        self::forget();
        return true;
    }

    public static function staffPass(int $employeeID): string
    {
        $connection = self::current();
        if (!$connection) {
            throw new Refusal('notConnected');
        }
        return Signing::staffPass($connection, (string) $employeeID, self::sealingKey());
    }

    /** A screen of the Console about the Assistant of the shop: appearance or install. */
    public static function consoleAddress(string $screen): string
    {
        $assistantID = self::current()['publicAssistantID'] ?? '';
        if ($assistantID === '') {
            return WISP_EMBED_CONSOLE;
        }
        return WISP_EMBED_CONSOLE . "/assistants/$assistantID/$screen";
    }
}
